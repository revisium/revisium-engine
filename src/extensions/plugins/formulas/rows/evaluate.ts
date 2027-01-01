import { failedRead, type RowDocument, type RowOutcome } from '@revisium/formula';
import type { Ctx } from '../../../contract.ts';
import type { Mark } from '../compile/types.ts';
import type { World } from '../model/tables-at-point.ts';
import { fetchInto, type Cache, type Lack } from './fetch.ts';
import { backKey, referrersData, rowData } from './library-input.ts';

export type Row = { id: string; uid?: string; data: unknown };

// One round of evaluation: what was fetched, the answers made of it, what the rows lacked.
type Round = { w: World; cache: Cache; answers: Map<string, unknown>; lacking: Map<string, Lack> };

const LACKING = failedRead('not fetched yet');

// Evaluates the rows until nothing they read is lacking: each round fetches what the one before asked for. A row is
// evaluated again only when it lacked something; the answers of one call are made once and given to every row.
export async function evaluated(ctx: Ctx, w: World, document: RowDocument, rows: Row[]) {
  const cache: Cache = new Map();
  const answers = new Map<string, unknown>();
  const outcomes: RowOutcome[] = [];
  for (let todo = rows.map((_, i) => i); todo.length;) {
    const round: Round = { w, cache, answers, lacking: new Map() };
    todo = todo.filter((i) => {
      const { outcome, lacked } = evaluateRow(round, document, rows[i]);
      outcomes[i] = outcome;

      return lacked;
    });
    await fetchInto(ctx, w, cache, round.lacking);
  }

  return { outcomes, cache };
}

function evaluateRow(round: Round, document: RowDocument, row: Row) {
  let lacked = false;
  const outside = (via: unknown, value: unknown) => {
    const m = via as Mark;
    const key = keyOf(m, value, row);
    if (key === null) {
      return null;
    }
    if (!round.cache.has(key)) {
      round.lacking.set(key, { ...m, uid: row.uid });
      lacked = true;

      return LACKING;
    }

    return answerOf(round, m, key);
  };
  const outcome = document.evaluate(row.data as Record<string, unknown>, { outside });

  return { outcome, lacked };
}

// A link's row by its value (null: a null link); the referrers of this row through their link.
function keyOf(m: Mark, value: unknown, row: Row): string | null {
  if ('to' in m) {
    return typeof value === 'string' ? value : null;
  }

  return backKey(m.back, m.link, row.uid ?? '');
}

function answerOf(round: Round, m: Mark, key: string): unknown {
  const answer = `${key}\n${'back' in m ? (m.sort ?? '') : ''}`;
  if (!round.answers.has(answer)) {
    round.answers.set(answer, answerFrom(round, m, key));
  }

  return round.answers.get(answer);
}

function answerFrom(round: Round, m: Mark, key: string): unknown {
  if ('to' in m) {
    return rowData(round.w, m.to, round.cache.get(key));
  }

  return referrersData(round.w, m, round.cache.get(key));
}
