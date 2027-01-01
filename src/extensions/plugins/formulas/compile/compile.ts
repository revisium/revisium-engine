import { compileRow, typesOf, type PlacedProblem, type RowDocument } from '@revisium/formula';
import { EngineError, type Path } from '../../../../engine/foundation/types/index.ts';
import { fields, type Node } from '../../../contract.ts';
import { bad, unsupported } from '../model/errors.ts';
import { KEYWORD } from '../model/kind.ts';
import { placeOf } from '../model/places.ts';
import type { World } from '../model/tables-at-point.ts';
import { formulaOf, type Formula } from './fields.ts';
import { referrersOf, typeAt } from './types.ts';

export type Schema = { schema: object; nodes: Node[] }; // a table's schema (refs resolved) and its tree
type Formulas = Map<string, Formula & { text: string }>; // by place
export type Compiled = { document: RowDocument; formulas: Formulas; backward: boolean };

// Once per schema tree and set of tables.
const compiled = new WeakMap<Node[], [string, Compiled]>();

// The formulas of a table's schema as one row document.
export function compile(w: World, table: string, s: Schema): Compiled {
  const key = `${table}\n${w.key}`;
  const hit = compiled.get(s.nodes);
  if (hit?.[0] === key) {
    return hit[1];
  }
  const c = compileAnew(w, table, s);
  compiled.set(s.nodes, [key, c]);

  return c;
}

function compileAnew(w: World, table: string, s: Schema): Compiled {
  const formulas: Formulas = new Map(
    fields(s.nodes, KEYWORD)
      .map((f) => formulaOf(s.schema, f))
      .map((g) => [placeOf(g.keys), g] as const),
  );
  const own = typeAt(w, s.schema, { table, keys: [] }, { other: false, hops: true });
  const out = compileRow(new Map([...formulas].map(([place, f]) => [place, f.text])), (place) =>
    typesOf(own, place, { referrers: referrersOf(w, table) }),
  );
  if (!out.ok) {
    throw refusal(table, formulas, out.problems[0]);
  }
  refuseNullResults(out.document, formulas);
  const backward = [...out.document.reads.values()].flat().some((r) => r.legs?.[0].via);

  return { document: out.document, formulas, backward };
}

function refuseNullResults(document: RowDocument, formulas: Formulas) {
  for (const [place, r] of document.results) {
    if (r.nullable && !formulas.get(place)!.nullable) {
      throw bad(`formula ${place} may give null, the field may not`);
    }
  }
}

function refusal(table: string, formulas: Map<string, { keys: Path }>, p: PlacedProblem) {
  const message = `formula ${p.place ?? ''}: ${p.message}`;
  if (p.reason === 'unknown-field') {
    return new EngineError('dangling_ref', message, [{ table, path: formulas.get(p.place!)!.keys }]);
  }
  if (p.reason === 'unsupported-type') {
    return unsupported(message);
  }

  return bad(message);
}
