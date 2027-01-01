import { EngineError, type Op, type Path, type Repeat } from '../types/index.ts';
import { under } from '../row-data/index.ts';
import { format } from './fields.ts';
import { isRef } from './keywords.ts';
import type { Node, Refs } from './types.ts';
import { nodes } from './walk.ts';

export type Place = { path: Path } & Repeat;

type Step = { from: Path; step: Path };

export const refsIn = (s: object): string[] =>
  nodes(s).flatMap((n) => (isRef(n.schema) && !n.schema.$ref.startsWith('#') ? [n.schema.$ref] : []));

// Not inside a union arm: migration ops do not reach there.
export function places(s: object, refs: Refs, is: (n: Node) => boolean): Place[] {
  const all = nodes(s, refs);
  const steps = recursionSteps(all);
  return all.flatMap((n) => (is(n) && n.path ? [placeOf(n.path, steps)] : []));
}

export const refPaths = (s: object, refs: Refs, name: string): Place[] =>
  places(s, refs, (n) => (n.owner === name && n.ptr === '') || n.use?.$ref === name);

// A move of a field a recursion steps through is refused: each step is taken as the data holds it before the op.
export function placed(o: Op, at: Place): Op {
  const movesStep = o.op === 'move' && at.every?.some((s) => under(s, [...at.path, ...o.to].slice(at.under)));
  if (movesStep) {
    throw new EngineError('unsupported', `${format(o.to)} holds a recursion: it cannot be moved`);
  }
  const out: any = { ...o, ...at, path: [...at.path, ...o.path] };
  if (o.op === 'move') {
    out.to = [...at.path, ...o.to];
  }
  return out as Op;
}

// A recursive local ref (`loop`) repeats the use of its target above it one step below.
function recursionSteps(all: Node[]): Step[] {
  return all.flatMap((n) => {
    const from = n.loop && n.path && useOf(n, n.loop);
    return from ? [{ from, step: n.path!.slice(from.length) }] : [];
  });
}

function useOf(n: Node, loop: string): Path | null | undefined {
  if (n.parent?.ptr === loop) {
    return n.parent.path;
  }
  return n.parent && useOf(n.parent, loop);
}

function placeOf(path: Path, steps: Step[]): Place {
  const over = steps.filter((r) => under(path, r.from));
  if (over.some((r) => r.from.length !== over[0].from.length)) {
    throw new EngineError('unsupported', `${format(path)} sits in two nested recursions: not migrated`);
  }
  if (over.length) {
    return { path, under: over[0].from.length, every: over.map((r) => r.step) };
  }
  return { path };
}
