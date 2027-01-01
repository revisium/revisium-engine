import assert from 'node:assert/strict';
import { test } from 'vitest';
import { Receipt } from '../../file/receipt.ts';

const photo = {
  size: 48211,
  mimeType: 'image/png',
  hash: 'sha256:ab12',
  fileName: 'lamp.png',
  width: 640,
  height: 480,
};

test('a receipt keeps every member the host reported, and only those', () => {
  assert.deepEqual(new Receipt('f-1', { ...photo, extension: 'png' } as object).members, photo);
});

test('a member the host did not report is blank; the hash defaults to sha1 of the file id', () => {
  assert.deepEqual(new Receipt('f-1', { size: 3 }).members, {
    size: 3,
    mimeType: '',
    hash: 'sha1:f-1',
    fileName: '',
    width: 0,
    height: 0,
  });
});

test('the same bytes are the same hash and size; the other members do not matter', () => {
  const receipt = new Receipt('f-1', photo);

  assert.equal(receipt.sameBytes({ hash: photo.hash, size: photo.size, fileName: 'other.png' }), true);
  assert.equal(receipt.sameBytes({ hash: photo.hash, size: 1 }), false);
  assert.equal(receipt.sameBytes({ hash: 'sha256:other', size: photo.size }), false);
});

test('a file that is not an image has width and height 0, whatever the host reports', () => {
  const pdf = new Receipt('f-2', { mimeType: 'application/pdf', width: 10, height: 5 });

  assert.deepEqual([pdf.members.width, pdf.members.height], [0, 0]);
  assert.deepEqual([new Receipt('f-1', photo).members.width, new Receipt('f-1', photo).members.height], [640, 480]);
});
