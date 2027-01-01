import assert from 'node:assert/strict';
import { test } from 'vitest';
import type { FileData } from '../../file/file-document.ts';
import { FileValue } from '../../file/file-value.ts';
import { Receipt } from '../../file/receipt.ts';

const blank = { size: 0, mimeType: '', hash: '', fileName: '', width: 0, height: 0 };
const described: FileData = {
  ...blank,
  fileId: 'f-1',
  status: 'pending',
  url: '',
  size: 5,
  mimeType: 'image/jpeg',
  hash: 'sha256:aa',
};

test('a new file is pending with blank members; without a file id it gets a random one', () => {
  assert.deepEqual(FileValue.pending('f-1').data, { ...blank, fileId: 'f-1', status: 'pending', url: '' });
  assert.match(FileValue.pending().data.fileId, /^[0-9a-f-]{36}$/);
});

test('an uploaded file has its url and the members of its receipt', () => {
  assert.deepEqual(FileValue.uploaded(new Receipt('f-1', { size: 3 })).data, {
    ...blank,
    fileId: 'f-1',
    status: 'uploaded',
    url: '/files/f-1',
    size: 3,
    hash: 'sha1:f-1',
  });
});

test('only a pending file with a hash has a description: an imported one', () => {
  assert.equal(new FileValue(described).description(), described);
  assert.equal(FileValue.pending('f-1').description(), undefined);
  assert.equal(FileValue.uploaded(new Receipt('f-1', {})).description(), undefined);
});

test("an upload's receipt is what the host reported over the description", () => {
  const receipt = new FileValue(described).receiptOfUpload({ fileName: 'sunset.jpg', size: 6 });

  assert.deepEqual(receipt.members, {
    ...blank,
    size: 6,
    mimeType: 'image/jpeg',
    hash: 'sha256:aa',
    fileName: 'sunset.jpg',
  });
});

test('a file that arrives pending keeps its description and loses its url', () => {
  const shared = { ...described, status: 'uploaded' as const, url: '/files/f-1' };

  assert.deepEqual(new FileValue(shared).describedPending().data, described);
});
