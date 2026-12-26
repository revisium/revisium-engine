import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nodes } from '../authoring.ts';
import { assetsOf, filesOf } from './values.ts';

const file = { 'x-file': true, type: 'object' };
const tree = nodes({
  type: 'object',
  properties: { cover: file, gallery: { type: 'array', items: file }, title: { type: 'string' } },
});

const cover = {
  fileId: 'f-1',
  status: 'uploaded',
  url: '/files/f-1',
  hash: 'sha1:f-1',
  size: 3,
  mimeType: 'image/png',
};
const shot = { fileId: 'f-2', status: 'pending', url: '' };

void test('the files of a row are the objects at every file field, array items included', () => {
  assert.deepEqual(filesOf(tree, { cover, gallery: [shot, null], title: 'a' }), [cover, shot]);
  assert.deepEqual(filesOf(tree, { title: 'a' }), []);
});

void test('an asset is a file with its description and the pointer of its place', () => {
  assert.deepEqual(assetsOf(tree, { cover, gallery: [shot] }), [
    { key: 'f-1', fileId: 'f-1', digest: 'sha1:f-1', size: 3, mimeType: 'image/png', url: '/files/f-1', at: '/cover' },
    { key: 'f-2', fileId: 'f-2', digest: '', size: 0, mimeType: '', url: '', at: '/gallery/0' },
  ]);
});
