import { isDeepStrictEqual } from 'node:util';
import type { At, IndexInfo } from '../../foundation/types/types.ts';
import { segments } from '../../foundation/schema-model/tree.ts';
import type { Scope } from '../../foundation/db/store.ts';
import { snapshot } from '../../foundation/db/store/tx.ts';
import type pg from 'pg';
import type { Schemas } from '../tables/catalog.ts';
import type { Edges } from '../refs/edges.ts';
import { entriesOf, specsOf, specsOfTable, type Entry, type Spec } from './entries.ts';
import { indexStates, type IndexState } from './store/registry.ts';

type Uses = { db: pg.Pool; schemas: Schemas; edges: Edges };

export function indexesOf({ db, schemas, edges }: Uses, s: Scope, at: At, name: string): Promise<IndexInfo[]> {
  return snapshot(db, s, at, async (q, p) => {
    const table = await schemas.table(q, p, name);
    const entries = entriesOf(table.raw);
    const declared = specsOf(table.nodes, entries);
    const implicit = specsOfTable(edges, table.schema).filter(
      (spec) => !declared.some((d) => isDeepStrictEqual(d, spec)),
    );
    const states = await indexStates(q, table.uid, [...declared, ...implicit]);
    return [
      ...entries.map((entry, i) => declaredInfo(entry, states[i])),
      ...implicit.map((spec, i) => implicitInfo(spec, states[entries.length + i])),
    ];
  });
}

// A row time is declared by its name and listed as a path of that name, like every other field.
function declaredInfo(entry: Entry, state: IndexState): IndexInfo {
  if (!entry.fields) {
    return { kind: 'search', ...state };
  }
  return { fields: entry.fields.map((field) => [field].flat()), ...state };
}

function implicitInfo(spec: Spec, state: IndexState): IndexInfo {
  return { fields: [segments(spec.fields[0].path)], implicit: true, ...state };
}
