import type { ValidateFunction } from 'ajv';
import type { Select } from '../../../foundation/types/index.ts';
import { rowsRefused } from '../../../foundation/kit/index.ts';
import type { Ctx, Plugin } from '../../../runtime/plugin-host/index.ts';
import { prepare } from './hooks.ts';
import type { TableRows, WriteOpts } from './types.ts';

// Rows of one table prepared by the plugins, then validated: the rows event and its valid rows.
export async function prepareRows(plugins: Plugin[], ctx: Ctx, { name, t, rows }: TableRows, o: WriteOpts = {}) {
  const e = await prepare(plugins, o.view ?? ctx, {
    kind: 'rows' as const,
    table: name,
    schema: t.schema,
    nodes: t.nodes,
    rows,
    ...o.event,
  });

  return { e, valid: validate(t.check, name, e.rows, o.bad) };
}

// The rows that match the schema (one validation per row); the others refuse (invalid_data, first 10), or are listed in
// `bad` (a preview).
function validate<R extends { id: string; data: unknown }>(
  check: ValidateFunction,
  table: string,
  rows: R[],
  bad?: Select[],
): R[] {
  const ok = rows.map((r) => check(r.data));
  const wrong = rows.filter((_, i) => !ok[i]).map((r) => ({ table, id: r.id }));
  const refused = wrong.length > 0 && !bad;
  if (refused) {
    throw rowsRefused('invalid_data', 'rows do not match the schema', wrong);
  }
  for (const w of wrong) {
    bad?.push(w);
  }

  return rows.filter((_, i) => ok[i]);
}
