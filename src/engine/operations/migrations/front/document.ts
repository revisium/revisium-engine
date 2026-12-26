import { EngineError, type Op } from '../../../foundation/types/types.ts';
import { identify, issuedIds, type Refs } from '../../../foundation/schema-model/tree.ts';
import type { Stored } from '../../../foundation/db/index.ts';
import { DEF, kindOf } from '../../../data/tables/catalog.ts';
import { documentOps } from './document-ops.ts';
import { plan, type Front, type RefsOf } from './plan.ts';

// Several documents at once (an apply) resolve the defaults of added fields in the catalog as edited; one alone resolves
// them as the Draft has it, so a cycle it would make is refused by the plan.
export function documentsFront(docs: Record<string, object>, refsOf: RefsOf, edited = true): Front {
  return (cat) => {
    const refs = refsOf(edited ? withDocuments(cat, docs) : cat);
    const ops = Object.entries(docs).flatMap(([name, doc]) => opsOfDocument(cat, name, { doc, refs }));
    return { ops, targets: plan(cat, ops, refsOf, docs) };
  };
}

export function documentFront(name: string, edit: (draft: object) => object, refsOf: RefsOf): Front {
  return (cat) => {
    const r = cat.find((x) => x.id === name);
    if (!r && name in refsOf([])) {
      throw new EngineError('unsupported', `a built-in changes by upgrade only: ${name}`);
    }

    if (!r) {
      throw new EngineError('not_found', `no such table or definition: ${name}`);
    }

    const draft = r.data.schema;
    const edited = edit(draft);
    issuedIds(edited, draft);
    return documentsFront({ [name]: identify(edited, draft, name, refsOf(cat)) }, refsOf, false)(cat);
  };
}

function withDocuments(cat: Stored[], docs: Record<string, object>): Stored[] {
  return cat.map((r) => (r.id in docs ? { ...r, data: { schema: docs[r.id] } } : r));
}

function opsOfDocument(cat: Stored[], name: string, to: { doc: object; refs: Refs }): Op[] {
  const head = cat.find((r) => r.id === name)!.data.schema;
  return documentOps(head, to.doc, to.refs).map((o) => ({ ...targetOf(name), ...o }) as Op);
}

function targetOf(name: string): { definition: string } | { table: string } {
  if (kindOf(name) === 'def') {
    return { definition: name.replace(DEF, '') };
  }

  return { table: name };
}
