import type { RowFailure, RowOutcome } from '@revisium/formula';
import { plain, type Ctx } from '../../../contract.ts';
import { compile, type Compiled, type Schema } from '../compile/compile.ts';
import { bad } from '../model/errors.ts';
import { KEYWORD } from '../model/kind.ts';
import { placeOf } from '../model/places.ts';
import { worldOf } from '../model/tables-at-point.ts';
import { evaluated, type Row } from './evaluate.ts';

type Noted<R> = R & { note?: unknown };

const SLICE = 10; // rows computed per load when a table reads backwards: at most SLICE * (CAP + 1) referrers in memory

// Every formula of the rows: the row the library computes, a failed field's fallback at its place, the note listing the
// failures by path (array indexes as numbers) with their reason and, for `upstream`, where they began (`from`). No
// failure, or no formula: note null. Rows are computed SLICE at a time when the table reads backwards (memory bound).
export async function computed<R extends Row>(ctx: Ctx, table: string, s: Schema, rows: R[]): Promise<Noted<R>[]> {
  const w = await worldOf(ctx);
  const c = compile(w, table, s);
  if (!c.formulas.size) {
    return rows.map((r) => ({ ...r, note: null }));
  }
  const out: Noted<R>[] = [];
  const slice = c.backward ? SLICE : rows.length;
  for (let i = 0; i < rows.length; i += slice) {
    const part = rows.slice(i, i + slice);
    const { outcomes } = await evaluated(ctx, w, c.document, part);
    for (const [j, r] of part.entries()) {
      out.push(stored(c, r, outcomes[j]));
    }
  }

  return out;
}

function stored<R extends Row>(c: Compiled, r: R, o: RowOutcome): Noted<R> {
  if (!plain(r.data)) {
    return r; // validation refuses it
  }
  if (!o.row) {
    throw bad(`formulas of row ${r.id}: ${o.failures[0]?.message}`);
  }
  const errors = o.failures.map((f) => fallenBack(c, o.row!, f));

  return { ...r, data: o.row, note: errors.length ? { [KEYWORD]: { errors } } : null };
}

// A failed field holds its fallback; its failure as the note lists it.
function fallenBack(c: Compiled, row: Record<string, unknown>, f: RowFailure) {
  const holder = f.pointer!.slice(0, -1).reduce((x: any, k) => x[k], row);
  holder[f.pointer!.at(-1)!] = c.formulas.get(
    placeOf(f.pointer!.map((k) => (typeof k === 'number' ? '*' : k))),
  )!.fallback;

  return { path: f.pointer, reason: f.reason, ...(f.cause !== undefined && { from: f.cause }) };
}
