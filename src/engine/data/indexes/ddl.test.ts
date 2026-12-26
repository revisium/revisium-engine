import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Key } from '../../versioning/keys/index.ts';
import { createIndexSql, createStatisticsSql, dropIndexSql, dropLeftoverSql, indexName } from './ddl.ts';
import { SEARCH, type Spec } from './entries.ts';

const TABLE = '0b9f6c1e-6a52-4f3c-9d3a-2f1d5c7e8a90';
const category: Key = { path: 'category', type: 'text' };
const price: Key = { path: 'price', type: 'number' };

// Names an index of an existing database already has: a change here would build every index again.
void test('an index name is the one an existing database holds for the same table and spec', () => {
  assert.equal(
    indexName(TABLE, { kind: 'ordered', fields: [{ path: 'year', type: 'number' }] }),
    'ix_6f97d0f732aeacba9a98a96938747833',
  );
  assert.equal(
    indexName(TABLE, { kind: 'ordered', fields: [{ path: 'year', type: 'text' }] }),
    'ix_39afc85f9c5b1429bffaebbdcb9a6dea',
  );
  assert.equal(indexName(TABLE, SEARCH), 'ix_f89b184d57af4468878d0874e738a616');
});

void test('an ordered index holds its keys, then id and the end of the version, partial on the table', () => {
  const spec: Spec = { kind: 'ordered', fields: [category, price] };
  assert.equal(
    createIndexSql('ix_a', TABLE, spec),
    `create index concurrently if not exists ix_a on revisium.ver (` +
      `(left(data #>> '{category}', 200) collate "C"), ` +
      `(case when jsonb_typeof(data #> '{price}') = 'number' then (data #>> '{price}')::float8 end), ` +
      `id, coalesce(ended, 9223372036854775807)) where tbl = '${TABLE}'`,
  );
});

void test('a set index is a GIN index over the values its path reaches', () => {
  assert.equal(
    createIndexSql('ix_b', TABLE, { kind: 'set', fields: [{ path: 'tags[]', type: 'text' }] }),
    `create index concurrently if not exists ix_b on revisium.ver ` +
      `using gin (jsonb_path_query_array(data, '$.tags[*]'::jsonpath) jsonb_path_ops) where tbl = '${TABLE}'`,
  );
});

void test('the search entry is a GIN index over the string and number values of the row', () => {
  assert.equal(
    createIndexSql('ix_c', TABLE, SEARCH),
    `create index concurrently if not exists ix_c on revisium.ver ` +
      `using gin (jsonb_to_tsvector('simple'::regconfig, data, '["string", "numeric"]'::jsonb)) where tbl = '${TABLE}'`,
  );
});

void test('statistics cover each compared expression; a set index has none', () => {
  assert.deepEqual(createStatisticsSql({ kind: 'ordered', fields: [category] }), [
    `create statistics if not exists revisium.st_810a0dfc0e162c19e347d247686ccb4e on ((left(data #>> '{category}', 200) collate "C")) from revisium.ver`,
  ]);
  assert.deepEqual(createStatisticsSql({ kind: 'set', fields: [{ path: 'tags[]', type: 'text' }] }), []);
  assert.equal(createStatisticsSql(SEARCH).length, 1);
});

void test('a drop is concurrent and names the schema; only a known leftover is dropped without `if exists`', () => {
  assert.equal(dropIndexSql('ix_a'), 'drop index concurrently if exists revisium.ix_a');
  assert.equal(dropLeftoverSql('ix_a'), 'drop index concurrently revisium.ix_a');
});
