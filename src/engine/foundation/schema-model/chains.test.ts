import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bundle } from './bundle.ts';
import { nodes } from './walk.ts';

// Definition i is a `$ref` to definition i + 1; the last is a string, or missing.
function chainOf(length: number, last: object | null = { type: 'string' }) {
  const refs: Record<string, object> = {};
  for (let i = 0; i < length; i++) {
    refs[`project:def-${i}`] = { $ref: `project:def-${i + 1}` };
  }
  if (last) {
    refs[`project:def-${length}`] = last;
  }
  return refs;
}

void test('a walk follows 3,200 chained definitions to the scalar at their end', () => {
  const walked = nodes({ $ref: 'project:def-0' }, chainOf(3200));
  assert.deepEqual(
    walked.map((n) => [n.schema.type, n.owner]),
    [['string', 'project:def-3200']],
  );
});

void test('a walk over a long chain whose last definition is missing refuses it as dangling_ref', () => {
  assert.throws(() => nodes({ $ref: 'project:def-0' }, chainOf(3200, null)), {
    code: 'dangling_ref',
    message: /project:def-3200/,
  });
});

void test('a bundle holds 2,200 chained definitions, each as an entry in the order they are reached', () => {
  const out = bundle({ $ref: 'project:def-0' }, chainOf(2200));
  const ids = Object.keys(out.$defs);
  assert.equal(ids.length, 2201);
  assert.deepEqual(ids.slice(0, 3), ['project:def-0', 'project:def-1', 'project:def-2']);
  assert.deepEqual(out.$defs['project:def-2200'], { type: 'string', $id: 'project:def-2200' });
});

void test('a bundle visits a target whole before the rest of the document that reaches it', () => {
  const refs = { 'project:A': { $ref: 'project:B' }, 'project:B': { type: 'string' }, 'project:C': { type: 'number' } };
  const doc = { type: 'object', properties: { a: { $ref: 'project:A' }, c: { $ref: 'project:C' } } };
  assert.deepEqual(Object.keys(bundle(doc, refs).$defs), ['project:A', 'project:B', 'project:C']);
});
