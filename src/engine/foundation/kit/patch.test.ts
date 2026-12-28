import assert from 'node:assert/strict';
import { test } from 'node:test';
import { patch } from './patch.ts';

const book = { title: 'War and Peace', 'isbn/13': 1, 'price~eur': 2, '~1': 3, tags: ['novel', 'russian'] };
const untouched = structuredClone(book);

const applies: [string, object, unknown][] = [
  ['~1 is a slash', { op: 'replace', path: '/isbn~113', value: 9 }, { ...book, 'isbn/13': 9 }],
  ['~0 is a tilde', { op: 'replace', path: '/price~0eur', value: 9 }, { ...book, 'price~eur': 9 }],
  ['~01 is "~1", not "/"', { op: 'replace', path: '/~01', value: 9 }, { ...book, '~1': 9 }],
  ['add at the end', { op: 'add', path: '/tags/2', value: 'epic' }, { ...book, tags: ['novel', 'russian', 'epic'] }],
  ['"-" appends', { op: 'add', path: '/tags/-', value: 'epic' }, { ...book, tags: ['novel', 'russian', 'epic'] }],
  ['move', { op: 'move', from: '/tags/0', path: '/tags/1' }, { ...book, tags: ['russian', 'novel'] }],
  ['replace the whole document', { op: 'replace', path: '', value: ['new'] }, ['new']],
];
const refusals: [object, string][] = [
  [{ op: 'add', path: '/tags/01', value: 'x' }, 'no index 01'],
  [{ op: 'add', path: '/tags/3', value: 'x' }, 'no index 3'],
  [{ op: 'replace', path: '/tags/2', value: 'x' }, 'no index 2'],
  [{ op: 'move', from: '/tags', path: '/tags/0' }, 'into itself'],
  [{ op: 'remove', path: '/missing-field' }, 'no missing-field'],
  [{ op: 'add', path: '/isbn~113/x', value: 1 }, 'no object or array'],
  [{ op: 'add', path: '/subtitle' }, 'no value'],
  [{ op: 'add', path: 'title', value: 1 }, 'not a JSON Pointer'],
  [{ op: 'add', path: '/price~2eur', value: 1 }, 'not a JSON Pointer'],
  [{ op: 'add', path: '/title~', value: 1 }, 'not a JSON Pointer'],
  [{ op: 'add', path: '/__proto__', value: { polluted: 1 } }, '__proto__'],
  [{ op: 'add', path: '/constructor/x', value: 1 }, 'no constructor'],
  [{ op: 'remove', path: '' }, 'whole document'],
];

void test('the applier: RFC 6901 pointers and RFC 6902 ops on a copy; an added value is a copy too', () => {
  for (const [what, op, want] of applies) assert.deepEqual(patch(book, [op as any]), want, what);
  assert.deepEqual(book, untouched, 'the document is untouched');
  const note = { text: 'first' };
  patch(book, [{ op: 'add', path: '/note', value: note }]).note.text = 'changed';
  assert.equal(note.text, 'first', 'an added value is a copy');
});

void test('the applier refuses the whole patch, naming why; copy and test are unsupported', () => {
  for (const [op, why] of refusals)
    assert.throws(
      () => patch(book, [op as any]),
      (e: any) => e.code === 'invalid_data' && e.message.includes(why),
      `${JSON.stringify(op)}: ${why}`,
    );
  for (const op of ['copy', 'test'])
    assert.throws(() => patch(book, [{ op, from: '/title', path: '/x', value: 1 } as any]), { code: 'unsupported' });
});
