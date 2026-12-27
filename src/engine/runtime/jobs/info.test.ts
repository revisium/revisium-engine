import assert from 'node:assert/strict';
import { test } from 'node:test';
import { progress, publicState } from './info.ts';
import type { JobRow } from './store/views.ts';

const row = (over: Partial<JobRow>) =>
  ({
    state: 'run',
    started: null,
    scanned: 0,
    applied: 0,
    total: 0,
    dirty: 0,
    pass: 0,
    plan: { passes: [] },
    ...over,
  }) as JobRow;

void test('a new job is queued until a worker begins it, then running in phase start', () => {
  assert.deepEqual(publicState(row({ state: 'new' })), { state: 'queued' });
  assert.deepEqual(publicState(row({ state: 'new', started: 'now' })), { state: 'running', phase: 'start' });
});

void test('an unfinished job is running in the phase of its step; a finished one shows how it ended', () => {
  assert.deepEqual(publicState(row({ state: 'sweep' })), { state: 'running', phase: 'sweep' });
  assert.deepEqual(publicState(row({ state: 'step' })), { state: 'running', phase: 'step' });
  assert.deepEqual(publicState(row({ state: 'cancelled' })), { state: 'cancelled' });
});

void test('the rows a job expects to read are never below the rows it read', () => {
  const shown = progress(row({ state: 'done', scanned: 30, total: 10 }));
  assert.equal(shown.total, 30);
  assert.equal(shown.eta, undefined);
});

void test('a running job that has read rows shows the seconds left at its rate so far', () => {
  const passes = [{ tbl: 't', name: 't', step: 'derive' }];
  const shown = progress(row({ scanned: 100, total: 300, elapsed: 10, plan: { passes } }));
  assert.equal(shown.eta, 20);
  assert.equal(shown.pass, '1 of 1');
});
