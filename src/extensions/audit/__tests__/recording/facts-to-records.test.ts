import assert from 'node:assert/strict';
import { test } from 'vitest';
import type { CallInfo, Fact } from '../../../contract.ts';
import { ADMIN, CHANGES, EDITS } from '../../levels.ts';
import { editsOf, eventsOf } from '../../recording/facts-to-records.ts';

const now = { was: 'changes' as const };
const commit: CallInfo = { op: 'commit', args: ['main', { message: 'm' }], project: 7 };
const committed: Fact = { kind: 'commit', branch: 3, rev: '12', parent: '11' };

test('a recorded call has its event, with the branch and revision its facts name', () => {
  assert.deepEqual(eventsOf(commit, [committed], CHANGES, now), [
    {
      op: 'commit',
      level: CHANGES,
      project: 7,
      branch: 3,
      rev: '12',
      job: undefined,
      detail: { branch: 'main', message: 'm', rev: '12', parent: '11' },
    },
  ]);
});

test('a call below the level, an unrecorded op and a dry run have no event', () => {
  assert.deepEqual(eventsOf(commit, [committed], ADMIN, now), []);
  assert.deepEqual(eventsOf({ op: 'put', args: [] }, [], EDITS, now), []);
  assert.deepEqual(eventsOf({ op: 'import', args: ['main', {}, 'd', { dry: true }] }, [], EDITS, now), []);
});

test("a job's phases are changes, a recompute's only when it fails", () => {
  const phase = (jobKind: string, p: 'queued' | 'failed'): Fact => ({
    kind: 'job',
    job: '5',
    branch: 3,
    jobKind,
    phase: p,
  });
  const step: CallInfo = { op: 'recompute', args: [], job: '5' };
  assert.deepEqual(
    eventsOf(step, [phase('recompute', 'queued'), phase('recompute', 'failed')], CHANGES, now).map((e) => e.level),
    [CHANGES],
  );
  assert.equal(eventsOf(step, [phase('squash', 'queued')], ADMIN, now)[0].level, ADMIN);
});

test('the rows of one branch, table and op make one edit, table-wide when any fact is', () => {
  const rows = (uids: string[] | null, n: number): Fact => ({ kind: 'rows', branch: 3, table: 't', uids, n });
  const put: CallInfo = { op: 'putMany', args: [] };
  assert.deepEqual(editsOf(put, [rows(['a'], 1), rows(['b'], 1)]), [
    { branch: 3, tbl: 't', op: 'putMany', uids: ['a', 'b'], n: 2 },
  ]);
  assert.deepEqual(editsOf(put, [rows(['a'], 1), rows(null, 4)]), [
    { branch: 3, tbl: 't', op: 'putMany', uids: null, n: 5 },
  ]);
});
