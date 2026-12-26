import { isDeepStrictEqual } from 'node:util';
import { EngineError, type Op, type Path } from '../../foundation/types/types.ts';
import { followOps } from '../../foundation/kit/data.ts';
import { INDEXES, nodes } from '../../foundation/schema-model/tree.ts';
import type { Ctx, Event } from '../../runtime/plugin-host/plugin.ts';
import { CATALOG, getRow } from '../../versioning/versions/store/versions.ts';
import { isTime } from '../../versioning/keys/index.ts';
import { kindOf } from '../tables/catalog.ts';
import { entriesOf, listPath, refuseEntry, specsOf, type Entry } from './entries.ts';

type SchemaEvent = Extract<Event, { kind: 'schema' }>;

export const indexHooks = {
  keyword: '',
  async prepare(ctx: Ctx, e: Event): Promise<void> {
    if (e.kind !== 'schema') {
      return;
    }
    const schema = e.schema as Record<string, unknown>;
    checkPlace(e, schema);
    if (!(INDEXES in schema)) {
      return;
    }
    if (!Array.isArray(schema[INDEXES])) {
      refuseEntry('a list of entries');
    }
    const before = await entriesBefore(ctx, e);
    const entries = entriesOf(schema).map((entry) => followed(entry, before, e));
    e.schema = { ...schema, [INDEXES]: normalForm(entries) };
  },
  async after(_: Ctx, e: Event): Promise<void> {
    if (e.kind === 'schema' && kindOf(e.table) === 'table') {
      specsOf(e.nodes, entriesOf(e.schema));
    }
  },
};

function checkPlace(e: SchemaEvent, schema: Record<string, unknown>): void {
  const belowRoot = nodes(schema).some((n) => INDEXES in n.schema && n.path?.length !== 0);
  const onDefinition = INDEXES in schema && kindOf(e.table) === 'def';
  if (belowRoot || onDefinition) {
    refuseEntry('only on the root of a table document');
  }
}

// Only a save with ops moves fields; a document save names its fields as they are now.
async function entriesBefore(ctx: Ctx, e: SchemaEvent): Promise<Entry[]> {
  if (!e.ops) {
    return [];
  }
  const row = await getRow(ctx.q, ctx.p, CATALOG, e.table);
  return row ? entriesOf(row.data.schema) : [];
}

function followed(entry: Entry, before: Entry[], e: SchemaEvent): Entry {
  const kept = before.some((was) => isDeepStrictEqual(was, entry)) && entry.fields;
  if (!kept) {
    return entry;
  }
  const ops = e.ops ?? [];
  return { ...entry, fields: entry.fields.map((field) => movedField(field, ops, { entry, table: e.table })) };
}

function movedField(field: Path | string, ops: Op[], at: { entry: Entry; table: string }): Path | string {
  if (isTime(field)) {
    return field;
  }
  return followOps(listPath(field, at.entry), ops) ?? removedInUse(at.entry, at.table);
}

function removedInUse(entry: Entry, table: string): never {
  throw new EngineError(
    'in_use',
    `x-indexes entry ${JSON.stringify(entry)} names a removed field: remove it in the same save`,
    [{ table }],
  );
}

function normalForm(entries: Entry[]): Entry[] {
  const byText = new Map(entries.map((entry) => [JSON.stringify(entry), entry]));
  return [...byText.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, entry]) => entry);
}
