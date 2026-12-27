import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { lineKind, piecePath } from './format.ts';

void test('a catalog line is a built-in, a definition or a table by its name', () => {
  assert.equal(lineKind('builtin:file'), 'builtin');
  assert.equal(lineKind('project:address'), 'definition');
  assert.equal(lineKind('posts'), 'table');
});

void test('a piece path holds the table name encoded and the piece number in five digits', () => {
  assert.equal(piecePath('a b/c', 12), 'rows/a%20b%2Fc/00012.ndjson');
});
