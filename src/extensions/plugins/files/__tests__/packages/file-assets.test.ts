import assert from 'node:assert/strict';
import { test } from 'vitest';
import { nodes } from '../../../../contract.ts';
import { fileAssets } from '../../packages/file-assets.ts';

const file = { 'x-file': true, type: 'object' };
const tree = nodes({ type: 'object', properties: { cover: file, gallery: { type: 'array', items: file } } });
const cover = {
  fileId: 'f-1',
  status: 'uploaded',
  url: '/files/f-1',
  hash: 'sha1:f-1',
  size: 3,
  mimeType: 'image/png',
};
const shot = { fileId: 'f-2', status: 'pending', url: '' };

test('an asset is a file with its description and the pointer of its place', () => {
  assert.deepEqual(fileAssets(tree, { cover, gallery: [shot] }), [
    { key: 'f-1', fileId: 'f-1', digest: 'sha1:f-1', size: 3, mimeType: 'image/png', url: '/files/f-1', at: '/cover' },
    { key: 'f-2', fileId: 'f-2', digest: '', size: 0, mimeType: '', url: '', at: '/gallery/0' },
  ]);
});
