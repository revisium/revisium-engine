import type { Op, SchemaPatch } from '../../../foundation/types/index.ts';
import { patch } from '../../../foundation/row-data/index.ts';
import type { Stored } from '../../../foundation/db/index.ts';
import { expectVersion } from '../../../data/tables/index.ts';
import { planDocument, planDocuments } from './document.ts';
import { plan, type Planned, type RefsOf } from './plan.ts';

// `g`: an upgrade's step (its documents are built-ins); `defer`: the schema events come later (an apply).
export type Args = {
  ops?: Op[];
  name?: string;
  document?: object;
  patch?: SchemaPatch[];
  documents?: Record<string, object>;
  cast?: 'lenient';
  loss?: boolean;
  expect?: string;
  g?: string;
  defer?: boolean;
};

// Run when the save is enqueued and again when its job starts, against the Draft as it is then.
export function planChange(cat: Stored[], a: Args, refsOf: RefsOf): Planned {
  if (a.documents) {
    return planDocuments(cat, a.documents, refsOf);
  }

  if (a.name === undefined) {
    return { ops: a.ops!, targets: plan(cat, a.ops!, refsOf) };
  }

  expectVersion(cat, a.name, a.expect);
  return planDocument(cat, a.name, documentEdit(a), refsOf);
}

function documentEdit(a: Args): (draft: object) => object {
  const edits = a.patch;
  if (edits) {
    return (draft) => patch(draft, edits);
  }

  return () => a.document!;
}
