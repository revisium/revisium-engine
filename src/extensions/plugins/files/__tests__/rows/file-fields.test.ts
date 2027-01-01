import assert from 'node:assert/strict';
import { test } from 'vitest';
import { nodes } from '../../../../contract.ts';
import { FileFields } from '../../rows/file-fields.ts';

const file = { 'x-file': true, type: 'object' };
const fields = new FileFields(
  nodes({
    type: 'object',
    properties: { cover: file, gallery: { type: 'array', items: file }, title: { type: 'string' } },
  }),
);
const cover = { fileId: 'f-1', status: 'uploaded', url: '/files/f-1' };
const shot = { fileId: 'f-2', status: 'pending', url: '' };

test('the files of a row are the objects at every file field, array items included', () => {
  assert.deepEqual(fields.list({ cover, gallery: [shot, null], title: 'a' }), [cover, shot]);
  assert.deepEqual(fields.list({ title: 'a' }), []);
});

test('each file is placed at its path', () => {
  assert.deepEqual(
    fields.placed({ cover, gallery: [shot] }).map((placed) => placed.at),
    [['cover'], ['gallery', '0']],
  );
});

test('a replacement reaches every file and nothing else', () => {
  const replaced = fields.replace({ cover, gallery: [shot], title: 'a' }, (f) => ({ ...f, url: 'x' }));

  assert.deepEqual(replaced, { cover: { ...cover, url: 'x' }, gallery: [{ ...shot, url: 'x' }], title: 'a' });
});

test('a table without a file field has none', () => {
  assert.equal(new FileFields(nodes({ type: 'object', properties: { title: { type: 'string' } } })).any, false);
  assert.equal(fields.any, true);
});
