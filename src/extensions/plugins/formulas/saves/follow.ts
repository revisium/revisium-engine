import { isDeepStrictEqual as same } from 'node:util';
import { rename, type FieldMove } from '@revisium/formula';
import type { Op, Path } from '../../../../engine/foundation/types/index.ts';
import { followOps, type Node } from '../../../contract.ts';
import { unsupported } from '../model/errors.ts';
import { WITH, byId, formulasOf } from '../model/kind.ts';
import { parsed } from '../model/language.ts';
import { placeOf } from '../model/places.ts';

// A save that leaves an expression as it was keeps what it reads: every field the step's ops move is renamed in it, and
// its own place moves with it. A changed expression binds by name.
export function followed(text: string, keys: Path, was: Node[], ops: Op[]): string {
  const moves = movesOf(was, ops);
  if (!moves.length) {
    return text;
  }
  const out = rename(parsed(text), { field: placeOf(keys), moves });
  if (!out.ok) {
    throw unsupported(`formula ${keys.join('.')}: ${out.problems[0].message}`);
  }

  return out.tree.source;
}

function movesOf(was: Node[], ops: Op[]): FieldMove[] {
  const moves = new Map<string, FieldMove>();
  for (const n of was) {
    const to = n.path && followOps(n.path, ops);
    if (to && !same(to, n.path)) {
      moves.set(placeOf(n.path!), { from: placeOf(n.path!), to: placeOf(to) });
    }
  }

  return [...moves.values()];
}

// The document as saved with each unchanged expression followed; `nodes` are its nodes, whose `ptr` reaches each in a copy.
export function followedSchema(schema: object, nodes: Node[], was: Node[], ops: Op[]): object {
  const before = byId(was);
  const s = structuredClone(schema);
  for (const f of formulasOf(nodes)) {
    const g = before.get(f.id);
    const node = nodeIn(s, f.n.ptr);
    if (g?.text === f.text) {
      node[WITH] = { ...node[WITH], expression: followed(f.text, g.keys, was, ops) };
    }
  }

  return s;
}

function nodeIn(s: object, ptr: string): any {
  return ptr
    .split('/')
    .slice(1)
    .reduce((x: any, k) => x[k], s);
}
