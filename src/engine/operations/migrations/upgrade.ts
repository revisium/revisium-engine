import type { Operation, Wait } from '../../foundation/types/types.ts';
import { version } from '../../foundation/schema-model/definitions.ts';
import { identify } from '../../foundation/schema-model/tree.ts';
import { type Scope, type Stored, snapshot } from '../../foundation/db/index.ts';
import { writeTransaction } from '../../versioning/calls/index.ts';
import { CATALOG, getRow } from '../../versioning/versions/index.ts';
import { admit } from '../../runtime/draft-guard/guards.ts';
import type { Ctx } from '../../runtime/plugin-host/plugin.ts';
import { writeCatalog } from '../../data/tables/catalog.ts';
import { migrating, type Uses } from './save.ts';

type Shipped = [id: string, doc: object][];

// The older built-ins are saved as documents in one migration, its step `<ref>@<version>` joined by spaces, so two
// branches upgraded apart hold the same step. Nothing left, a retry of a completed upgrade too, still stores a request id.
export async function upgrade(engine: Uses, s: Scope, branch: string, o: Wait = {}): Promise<Operation> {
  const shipped = Object.entries(engine.schemas.shipped);
  const had = await snapshot(engine.db, s, { branch, at: 'draft' }, (q, p) =>
    Promise.all(shipped.map(([id]) => getRow(q, p, CATALOG, id))),
  );
  const missing = missingBuiltIns(shipped, had);
  const add = async (ctx: Ctx) => {
    await admit(ctx.q, ctx.p.branch, 'createDefinition');
    await writeCatalog(ctx.q, ctx.p, missing);
  };
  const older = olderBuiltIns(shipped, had);
  if (older.length) {
    const documents = Object.fromEntries(older);
    const g = older.map(([id, doc]) => `${id}@${version(doc)}`).join(' ');
    return migrating(engine, s, { branch, op: 'setSchema', args: { documents, g }, before: add }, o);
  }

  if (missing.length) {
    await engine.inDraft(s, branch, 'createDefinition', add);
  } else {
    await writeTransaction(engine.db, async () => undefined);
  }

  return { done: true };
}

function missingBuiltIns(shipped: Shipped, had: (Stored | null)[]) {
  return shipped.flatMap(([id, doc], i) => (had[i] ? [] : [{ id, data: { schema: identify(doc) } }]));
}

function olderBuiltIns(shipped: Shipped, had: (Stored | null)[]): Shipped {
  return shipped.flatMap(([id, doc], i): Shipped => {
    const row = had[i];
    if (!row || version(row.data.schema) === version(doc)) {
      return [];
    }

    return [[id, identify(doc, row.data.schema, id)]];
  });
}
