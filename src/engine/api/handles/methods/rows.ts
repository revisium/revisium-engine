import type { Batch, Expect, PutExpect, Row, RowSet, SchemaPatch, Wait } from '../../../foundation/types/index.ts';
import { checked } from '../../../data/reads/index.ts';
import { batch, copyRow, givenExpect, many, moveIn, one, writeRows } from '../../../data/rows/index.ts';
import type { Scoped } from '../types.ts';

// The row methods take the public API's positional arguments, five at most.
export function rowMethods({ engine: core, s }: Scoped) {
  return {
    put: (branch: string, name: string, id: string, data: unknown, o: PutExpect = {}) =>
      writeRows(core, s, { branch, op: 'put', name, rows: [{ id, data, expect: givenExpect(o) }] }).then(one),
    putMany: (branch: string, name: string, rows: (Row & PutExpect)[]) =>
      writeRows(core, s, { branch, op: 'putMany', name, rows }),
    rename: (branch: string, name: string, id: string, to: string, o?: Expect) =>
      moveIn(core, s, { branch, name, id, to }, o),
    remove: (branch: string, name: string, id: string, o?: Expect) =>
      moveIn(core, s, { branch, name, id, to: null }, o),
    patch: (branch: string, name: string, id: string, patch: SchemaPatch[], o: Expect = {}) =>
      many(core, s, { branch, op: 'patch', name, rows: { ids: [id] }, how: { patch } }, o),
    patchMany: (branch: string, name: string, rows: RowSet, patch: SchemaPatch[], o?: Wait) =>
      many(core, s, { branch, op: 'patchMany', name, rows: checked(rows), how: { patch } }, o),
    removeMany: (branch: string, name: string, rows: RowSet, o?: Wait) =>
      many(core, s, { branch, op: 'removeMany', name, rows: checked(rows), how: { remove: true } }, o),
    copy: (branch: string, name: string, id: string, to: string, o?: Expect) =>
      copyRow(core, s, { branch, name, id, to }, o),
    batch: (branch: string, changes: Batch) => batch(core, s, branch, changes),
  };
}
