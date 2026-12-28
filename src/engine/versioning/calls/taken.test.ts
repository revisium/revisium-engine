import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { takenAtCall } from './taken.ts';

void test('a plain object is copied: a change to the original after the call is not seen', () => {
  const options = { expect: 'v1' };
  const taken = takenAtCall(options);
  options.expect = 'v2';
  assert.equal(taken.expect, 'v1');
});

void test('a plain object of another realm is copied too', () => {
  const options = runInNewContext('({ expect: "v1" })') as { expect: string };
  const taken = takenAtCall(options);
  options.expect = 'v2';
  assert.equal(taken.expect, 'v1');
  assert.equal(Object.getPrototypeOf(taken), Object.getPrototypeOf(options));
});

void test('a property that is not enumerable stays, and so does toJSON', () => {
  const options = Object.defineProperties(
    {},
    {
      select: { value: [{ table: 't' }], enumerable: false },
      toJSON: { value: () => 'stable', enumerable: false },
    },
  ) as { select: object[] };
  const taken = takenAtCall(options);
  assert.equal(taken.select, options.select);
  assert.equal(JSON.stringify(taken), '"stable"');
});

void test('an accessor stays an accessor: it is not read when the call is made', () => {
  let reads = 0;
  const options = {
    get expect() {
      reads += 1;
      return 'v1';
    },
  };
  const taken = takenAtCall(options);
  assert.equal(reads, 0);
  assert.equal(taken.expect, 'v1');
});

void test('an object of another prototype, as a plugin option, is passed as it is', () => {
  class Options {
    expect = 'v1';
  }
  const options = new Options();
  assert.equal(takenAtCall(options), options);
  const custom = Object.create({ kind: 'custom' }) as object;
  assert.equal(takenAtCall(custom), custom);
});
