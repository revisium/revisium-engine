import { isDeepStrictEqual as same } from 'node:util';
import { EngineError, type Op, type Path } from '../../../foundation/types/types.ts';
import { under } from '../../../foundation/kit/data.ts';
import { placed as placedAt, places } from '../../../foundation/schema-model/definitions.ts';
import { ID, expanded, nodes, type Node, type Refs } from '../../../foundation/schema-model/tree.ts';
import { addedValue } from './added-value.ts';

export type Change = Op extends infer O ? (O extends unknown ? Omit<O, 'table' | 'definition'> : never) : never;

type Placed = Map<string, Node>;

type Pair = { head: Placed; doc: Placed };

const below = (p: Path, q: Path) => q.length < p.length && under(p, q);

const idOf = (n: Node): string => n.schema[ID];

// An added node is taken as written; the rest is compared on the effective documents (a kind's use is its node).
export function documentOps(head: any, doc: any, refs: Refs): Change[] {
  const written = new Map(nodes(doc).map((n) => [idOf(n), n.schema]));
  const ops = opsBetween(expanded(head, refs), expanded(doc, refs), refs);
  return ops.map((o) => (o.op === 'add' ? { ...o, schema: written.get(o.id!) } : o));
}

function opsBetween(head: any, doc: any, refs: Refs, root = doc): Change[] {
  const pair = { head: placedNodes(head), doc: placedNodes(doc) };
  const paths = new Map([...pair.head].map(([id, n]) => [id, n.path!]));
  const gone = removedTops(pair);
  const out: Change[] = gone.filter((n) => !keepsMoved(pair, n)).map((n) => removal(n, n.path!));
  out.push(...moves(pair, paths));
  out.push(...gone.filter((n) => keepsMoved(pair, n)).map((n) => removal(n, paths.get(idOf(n))!)));
  out.push(...casts(pair));
  out.push(...additions(pair, refs, root));
  out.push(...definitionOps(head, doc, refs, root));
  return out;
}

function placedNodes(s: object): Placed {
  const placed = nodes(s).filter((n) => n.path?.length && n.path.at(-1) !== '*');
  return new Map(placed.map((n) => [idOf(n), n]));
}

function removedTops({ head, doc }: Pair): Node[] {
  const removed = (n: Node) => !doc.has(idOf(n));
  const underRemoved = (n: Node) => [...head.values()].some((o) => removed(o) && below(n.path!, o.path!));
  return [...head.values()].filter((n) => removed(n) && !underRemoved(n));
}

function keepsMoved({ head, doc }: Pair, n: Node): boolean {
  return [...head.values()].some((o) => doc.has(idOf(o)) && below(o.path!, n.path!));
}

function removal(n: Node, path: Path): Change {
  return { op: 'remove', id: idOf(n), path };
}

// Shallower targets first; `paths` follows each move, so the nodes below a moved one are found where it put them.
function moves({ head, doc }: Pair, paths: Map<string, Path>): Change[] {
  const targetDepth = (n: Node) => doc.get(idOf(n))!.path!.length;
  const kept = [...head.values()].filter((n) => doc.has(idOf(n))).sort((a, b) => targetDepth(a) - targetDepth(b));
  const out: Change[] = [];
  for (const n of kept) {
    const from = paths.get(idOf(n))!;
    const to = doc.get(idOf(n))!.path!;
    if (!same(from, to)) {
      if (heldByAnother(paths, doc, idOf(n), to)) {
        throw swapRefused(from, to);
      }

      out.push({ op: 'move', id: idOf(n), path: from, to });
      followMove(paths, from, to);
    }
  }

  return out;
}

function heldByAnother(paths: Map<string, Path>, doc: Placed, id: string, to: Path): boolean {
  return [...paths].some(([o, p]) => o !== id && doc.has(o) && same(p, to));
}

function swapRefused(from: Path, to: Path): EngineError {
  return new EngineError(
    'unsupported',
    `${from.join('.')} moves onto ${to.join('.')}, which another field still holds: save the two moves apart`,
  );
}

function followMove(paths: Map<string, Path>, from: Path, to: Path): void {
  for (const [id, p] of paths) {
    if (under(p, from)) {
      paths.set(id, [...to, ...p.slice(from.length)]);
    }
  }
}

function scalarKind(s: any): 'string' | 'number' | undefined {
  const types = [s.type].flat().filter((x) => x !== 'null');
  if (types.length !== 1) {
    return undefined;
  }

  return ({ string: 'string', number: 'number', integer: 'number' } as const)[types[0] as string];
}

function casts({ head, doc }: Pair): Change[] {
  const out: Change[] = [];
  for (const [id, n] of doc) {
    const was = head.get(id)?.schema;
    const to = scalarKind(n.schema);
    if (was && to && scalarKind(was) && scalarKind(was) !== to) {
      out.push({ op: 'cast', id, path: n.path!, to });
    }
  }

  return out;
}

function additions({ head, doc }: Pair, refs: Refs, root: object): Change[] {
  const added = [...doc.values()].filter((n) => !head.has(idOf(n)));
  const requiredTop = (n: Node) => n.required && !added.some((o) => below(n.path!, o.path!));
  return added.filter(requiredTop).map((n): Change => ({
    op: 'add',
    id: idOf(n),
    path: n.path!,
    schema: n.schema,
    default: addedValue(n.schema, refs, root),
  }));
}

// A local definition's ops are placed at every use of it in the document.
function definitionOps(head: any, doc: any, refs: Refs, root: object): Change[] {
  const uses = (name: string) => places(root, refs, (n) => !n.owner && n.ptr === `/$defs/${name}`);
  const shared = Object.keys(doc.$defs ?? {}).filter((name) => head.$defs?.[name]);
  return shared.flatMap((name) =>
    opsBetween(head.$defs[name], doc.$defs[name], refs, root).flatMap((o) =>
      uses(name).map((p) => placedAt(o as Op, p)),
    ),
  );
}
