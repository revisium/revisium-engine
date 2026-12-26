import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Q } from '../../foundation/db/index.ts';
import { CATALOG, listRows, moveRow } from './index.ts';

type Statement = { text: string };

// A client that answers each statement with the next of `answers` and keeps the statements' text.
function client(...answers: object[][]) {
  const texts: string[] = [];
  const q = {
    query: async (s: Statement) => {
      texts.push(s.text);
      return { rows: answers.shift() ?? [] };
    },
  };
  return { q: q as unknown as Q, texts };
}

const p = { branch: 1, rev: '8589934592' };

void test('an empty cursor over the catalog keeps its exclusive bound', async () => {
  const { q, texts } = client();
  await listRows(q, p, CATALOG, { after: '', limit: null });
  assert.match(texts[0], /v\.id > \$/);
});

void test('a move that writes more than one version is refused, not counted as one', async () => {
  const { q } = client([{ uid: 'a' }, { uid: 'b' }], []);
  await assert.rejects(moveRow(q, p, { tbl: 'tbl-uid', id: 'twice' }, null), { code: 'not_found' });
});
