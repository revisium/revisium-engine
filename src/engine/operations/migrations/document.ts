// Schema as a document: the client sends a whole edited schema of a table or definition (or a JSON Patch to it). The
// engine tells what changed by node identity, `x-id` on every node (kept, or assigned: kit/tree.ts `identify`), and
// derives the ops on the rows; `plan` (features/schema/ops.ts) and the one executor (features/migration/job.ts) run them with the
// document as the target schema. Member order is `x-order` on every object (jsonb keeps no key order).
import { isDeepStrictEqual as same } from 'node:util';
import { EngineError, type Op, type Path } from '../../foundation/types/types.ts';
import { DEF, kindOf } from '../../data/tables/catalog.ts';
import { under } from '../../foundation/kit/data.ts';
import { placed as placedAt, places } from '../../foundation/schema-model/definitions.ts';
import { ID, expanded, identify, issuedIds, nodes, type Node, type Refs } from '../../foundation/schema-model/tree.ts';
import { empty, plan, type Front } from './ops.ts';
import type { Stored } from '../../foundation/db/index.ts';

type Change = Op extends infer O ? (O extends unknown ? Omit<O, 'table' | 'definition'> : never) : never;

const kind = (s: any) => {
  const t = [s.type].flat().filter((x) => x !== 'null');
  return t.length === 1
    ? ({ string: 'string', number: 'number', integer: 'number' } as const)[t[0] as string]
    : undefined;
};
const below = (p: Path, q: Path) => q.length < p.length && under(p, q);

// The ops on the rows from `head` to `doc` (both with ids), in an order the rows can take them one after another:
// removals (of what keeps nothing), moves and renames (shallower target first), the other removals, casts, additions.
// Everything else (nullable, required, constraints, enum, union arms, order) changes the schema only: rows are validated.
// A local definition's (`$defs`) ops follow, placed at every use of it in the document (`root`). Computed on the effective
// documents (a kind's use is the node it stands for); an added node is taken as written.
const derive = (head: any, doc: any, refs: Refs): Change[] => {
  const written = new Map(nodes(doc).map((n) => [n.schema[ID], n.schema]));
  return opsOf(expanded(head, refs), expanded(doc, refs), refs).map((o) =>
    o.op === 'add' ? { ...o, schema: written.get(o.id) } : o,
  );
};
function opsOf(head: any, doc: any, refs: Refs, root = doc): Change[] {
  const placed = (s: object) =>
    new Map(
      nodes(s)
        .filter((n) => n.path?.length && n.path.at(-1) !== '*')
        .map((n) => [n.schema[ID], n]),
    );
  const h = placed(head);
  const d = placed(doc);
  const at = new Map([...h].map(([id, n]) => [id, n.path!]));
  const removed = (n: Node) => !d.has(n.schema[ID]);
  const underRemoved = (n: Node) => [...h.values()].some((o) => removed(o) && below(n.path!, o.path!));
  const gone = [...h.values()].filter((n) => removed(n) && !underRemoved(n));
  const keeps = (n: Node) => [...h.values()].some((o) => d.has(o.schema[ID]) && below(o.path!, n.path!));
  const out: Change[] = gone.filter((n) => !keeps(n)).map((n) => ({ op: 'remove', id: n.schema[ID], path: n.path! }));
  const kept = [...h.values()].filter((n) => !removed(n));
  const shallowerTargetFirst = (a: Node, b: Node) =>
    d.get(a.schema[ID])!.path!.length - d.get(b.schema[ID])!.path!.length;
  for (const n of kept.sort(shallowerTargetFirst)) {
    const from = at.get(n.schema[ID])!;
    const to = d.get(n.schema[ID])!.path!;
    if (same(from, to)) continue;
    const held = [...at].find(([o, p]) => o !== n.schema[ID] && d.has(o) && same(p, to)); // a swap: the first move would erase the other's values
    if (held)
      throw new EngineError(
        'unsupported',
        `${from.join('.')} moves onto ${to.join('.')}, which another field still holds: save the two moves apart`,
      );
    out.push({ op: 'move', id: n.schema[ID], path: from, to });
    for (const [id, p] of at) if (under(p, from)) at.set(id, [...to, ...p.slice(from.length)]);
  }
  out.push(...gone.filter(keeps).map((n): Change => ({ op: 'remove', id: n.schema[ID], path: at.get(n.schema[ID])! })));
  for (const [id, n] of d) {
    const was = h.get(id)?.schema;
    const to = kind(n.schema);
    const retyped = was && to && kind(was) && kind(was) !== to;
    if (retyped) out.push({ op: 'cast', id, path: n.path!, to });
  }
  const added = [...d.values()].filter((n) => !h.has(n.schema[ID]));
  const requiredTop = (n: Node) => n.required && !added.some((o) => below(n.path!, o.path!));
  for (const n of added.filter(requiredTop))
    out.push({ op: 'add', id: n.schema[ID], path: n.path!, schema: n.schema, default: empty(n.schema, refs, root) });
  const uses = (name: string) => places(root, refs, (n) => !n.owner && n.ptr === `/$defs/${name}`);
  for (const name of Object.keys(doc.$defs ?? {}))
    if (head.$defs?.[name])
      out.push(
        ...opsOf(head.$defs[name], doc.$defs[name], refs, root).flatMap((o) =>
          uses(name).map((p) => placedAt(o as Op, p)),
        ),
      );
  return out;
}

// The document front: the Draft's schemas of tables and definitions (`project:<name>`) → the documents `docs` (several at
// once: an apply, whose defaults of added fields resolve in the catalog as edited; one alone: as the Draft has it, so a
// cycle it would make is refused by the plan).
export const documentsFront =
  (docs: Record<string, object>, refsOf: (cat: Stored[]) => Refs, edited = true): Front =>
  (cat) => {
    const refs = refsOf(edited ? cat.map((r) => (r.id in docs ? { ...r, data: { schema: docs[r.id] } } : r)) : cat);
    const ops = Object.entries(docs).flatMap(([name, doc]) =>
      derive(cat.find((r) => r.id === name)!.data.schema, doc, refs).map(
        (o) => ({ ...(kindOf(name) === 'def' ? { definition: name.replace(DEF, '') } : { table: name }), ...o }) as Op,
      ),
    );
    return { ops, targets: plan(cat, ops, refsOf, docs) };
  };
// One document of `name`: the one `edit` makes of the Draft's.
export const documentFront =
  (name: string, edit: (draft: object) => object, refsOf: (cat: Stored[]) => Refs): Front =>
  (cat) => {
    const r = cat.find((x) => x.id === name);
    if (!r && name in refsOf([])) throw new EngineError('unsupported', `a built-in changes by upgrade only: ${name}`); // a kind
    if (!r) throw new EngineError('not_found', `no such table or definition: ${name}`);
    const draft = r.data.schema;
    const edited = edit(draft);
    issuedIds(edited, draft);
    return documentsFront({ [name]: identify(edited, draft, name, refsOf(cat)) }, refsOf, false)(cat);
  };
