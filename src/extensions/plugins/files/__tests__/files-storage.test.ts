import assert from 'node:assert/strict';
import { test } from 'vitest';
import type { Q } from '../../../contract.ts';
import { FilesStorage } from '../files-storage.ts';

function recording(): { q: Q; statements: string[] } {
  const statements: string[] = [];
  const q = {
    query: async (statement: { text: string }) => {
      statements.push(statement.text);
      return { rows: [] };
    },
  } as unknown as Q;

  return { q, statements };
}

test("a job that is no import or apply stages no holds: its switch and cleanup run no statement on the files' tables", async () => {
  const storage = new FilesStorage();
  const { q, statements } = recording();

  await storage.switched(q, { id: '7', kind: 'migrate', args: {} });
  await storage.cleaned(q, { id: '7', kind: 'migrate', args: {} });
  assert.deepEqual(statements, []);

  await storage.switched(q, { id: '8', kind: 'import', args: {} });
  await storage.cleaned(q, { id: '9', kind: 'apply', args: {} });
  assert.ok(statements.length > 0, 'an import and an apply promote and release their staged holds');
});
