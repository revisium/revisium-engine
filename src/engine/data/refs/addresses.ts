import type { Path } from '../../foundation/types/index.ts';
import { format, type Node } from '../../foundation/schema-model/index.ts';
import type { Ctx } from '../../runtime/plugin-host/index.ts';
import { CATALOG } from '../../versioning/versions/index.ts';
import { catalog } from '../tables/index.ts';

export const TABLES = '#tables';
export const FIELDS = '#fields';

type TableNodes = { name: string; uid: string; nodes: Node[] };

export const uidOf = async (ctx: Ctx, name: string) =>
  name === TABLES ? CATALOG : (await ctx.tables()).find((t) => t.name === name)?.uid;

// How a field reference names the field, as written: `#<table>`, then its path.
export const fieldKey = (table: string, path: Path) => `#${table}\0${format(path)}`;

export async function fieldsOf(ctx: Ctx, ts: TableNodes[]) {
  const defs = new Map((await catalog(ctx.q, ctx.p)).defs.map((d) => [d.id, d.uid]));
  return ts.flatMap((t) =>
    t.nodes
      .filter((n) => n.path?.length)
      .map((n) => ({
        key: fieldKey(t.name, n.path!),
        path: format(n.path!),
        addr: [t.uid, ...(n.site ?? []).map((x) => defs.get(x) ?? x), n.schema['x-id']].join('/'),
      })),
  );
}
