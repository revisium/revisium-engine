import assert from 'node:assert/strict';
import { test } from 'node:test';
import { keyExpression, searchExpression, setExpression } from './index.ts';

void test('a text key is the first 200 characters of the value in code-point order', () => {
  assert.equal(
    keyExpression({ path: 'specs.color', type: 'text' }),
    `(left(v.data #>> '{specs,color}', 200) collate "C")`,
  );
});

void test('a number key is the value as float8 and null for any other JSON type', () => {
  assert.equal(
    keyExpression({ path: 'price', type: 'number' }),
    `(case when jsonb_typeof(v.data #> '{price}') = 'number' then (v.data #>> '{price}')::float8 end)`,
  );
});

void test('a key with a column reads the column of the version, not the data', () => {
  assert.equal(
    keyExpression({ path: '#createdAt', type: 'text', column: 'created' }),
    `(left(v.created, 200) collate "C")`,
  );
});

void test('the row alias is a parameter: the index DDL spells a key without one', () => {
  assert.equal(keyExpression({ path: 'title', type: 'text' }, ''), `(left(data #>> '{title}', 200) collate "C")`);
});

void test('a set expression collects every value a path through arrays reaches', () => {
  assert.equal(setExpression('tags[].name'), `jsonb_path_query_array(v.data, '$.tags[*].name'::jsonpath)`);
  assert.equal(setExpression('tags[]', ''), `jsonb_path_query_array(data, '$.tags[*]'::jsonpath)`);
});

void test('a search vector reads the whole row or one path, every value or strings and numbers only', () => {
  assert.equal(
    searchExpression(undefined, true),
    `jsonb_to_tsvector('simple'::regconfig, data, '["string", "numeric"]'::jsonb)`,
  );
  assert.equal(
    searchExpression('body.text', false),
    `jsonb_to_tsvector('simple'::regconfig, data #> '{body,text}'::text[], '["all"]'::jsonb)`,
  );
});
