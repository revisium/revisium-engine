import type { Op, SchemaPatch } from '../../../foundation/types/types.ts';
import { patch } from '../../../foundation/kit/data.ts';
import { expectVersion } from '../../../data/tables/catalog.ts';
import { documentFront, documentsFront } from './document.ts';
import { plan, type Front, type RefsOf } from './plan.ts';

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

export function frontOf(a: Args, refsOf: RefsOf): Front {
  if (a.documents) {
    return documentsFront(a.documents, refsOf);
  }

  if (a.name === undefined) {
    const ops = a.ops!;
    return (cat) => ({ ops, targets: plan(cat, ops, refsOf) });
  }

  return expectedDocumentFront(a, a.name, refsOf);
}

function expectedDocumentFront(a: Args, name: string, refsOf: RefsOf): Front {
  const front = documentFront(name, documentEdit(a), refsOf);
  return (cat) => {
    expectVersion(cat, name, a.expect);
    return front(cat);
  };
}

function documentEdit(a: Args): (draft: object) => object {
  const edits = a.patch;
  if (edits) {
    return (draft) => patch(draft, edits);
  }

  return () => a.document!;
}
