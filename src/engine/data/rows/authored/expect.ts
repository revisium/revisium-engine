import { EngineError, type PutExpect } from '../../../foundation/types/index.ts';
import { rowsRefused } from '../../../foundation/kit/index.ts';
import type { Node } from '../../../foundation/schema-model/index.ts';
import type { Ctx } from '../../../runtime/plugin-host/index.ts';
import { getRow } from '../../../versioning/versions/index.ts';
import { shown } from '../../reads/index.ts';
import type { Compiled } from '../../tables/index.ts';
import type { Uses } from '../types.ts';

// The expectation the caller's options hold as their own, as a spread copies them.
export const givenExpect = <O extends { expect?: unknown }>(o: O) => ({ ...o }).expect as O['expect'];

type Showing = Pick<Uses, 'plugins' | 'edges' | 'ctxOf'>;
type Subject = { table: string; id: string };

// Rows with an expected version must still show that version in the Draft, as read (references by the ids they show; the
// branch is locked exclusively, so no other write lands between this check and the write). A create-only row (`expect:
// null`) must not exist: `exists`, refused after the stale versions.
export async function expect(
  engine: Showing,
  ctx: Ctx,
  t: { uid: string; name: string; nodes: Node[] },
  rows: ({ id: string } & PutExpect)[],
) {
  const stale: Subject[] = [];
  const taken: Subject[] = [];
  for (const r of rows) {
    if (r.expect === undefined) {
      continue;
    }
    const version = await versionShown(engine, ctx, t, r.id);
    const createOnly = r.expect === null;
    if (createOnly && version !== undefined) {
      taken.push({ table: t.name, id: r.id });
    }
    if (!createOnly && version !== r.expect) {
      stale.push({ table: t.name, id: r.id });
    }
  }
  refuseRows('conflict', 'changed since read', stale);
  refuseRows('exists', 'rows exist', taken);
}

async function versionShown(engine: Showing, ctx: Ctx, t: { uid: string; nodes: Node[] }, id: string) {
  const row = await getRow(ctx.q, ctx.p, t.uid, id);
  const [readable] = await shown(engine, ctx, t.nodes, row ? [row] : []);

  return readable?.version;
}

function refuseRows(code: 'conflict' | 'exists', reason: string, rows: Subject[]) {
  if (rows.length) {
    throw new EngineError(code, `${reason}: ${rows.map((r) => r.id).join(', ')}`, rows);
  }
}

// Rows of table `t` by id; an id no row holds is not_found, named in table `name`.
export async function byIds(ctx: Ctx, t: Compiled, name: string, ids: string[]) {
  const rows = await ctx.store.byId(t.uid, ids);
  const missing = ids.filter((id) => !rows.some((r) => r.id === id));
  if (missing.length) {
    throw rowsRefused(
      'not_found',
      `no such rows in ${name}`,
      missing.map((id) => ({ table: name, id })),
    );
  }

  return rows;
}
