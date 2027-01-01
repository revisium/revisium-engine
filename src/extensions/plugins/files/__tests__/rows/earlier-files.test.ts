import assert from 'node:assert/strict';
import { test } from 'vitest';
import { nodes } from '../../../../contract.ts';
import { FileValue } from '../../file/file-value.ts';
import { Receipt } from '../../file/receipt.ts';
import { EarlierFiles } from '../../rows/earlier-files.ts';
import { FileFields } from '../../rows/file-fields.ts';

const fields = new FileFields(nodes({ type: 'object', properties: { cover: { 'x-file': true, type: 'object' } } }));
const uploaded = FileValue.uploaded(new Receipt('f-1', { size: 3 })).data;
const pending = FileValue.pending('f-1').data;

test('of the stored versions of a row, an uploaded file wins over a pending one', () => {
  const earlier = new EarlierFiles(fields, [
    { id: 'lamp', data: { cover: uploaded } },
    { id: 'lamp', data: { cover: pending } },
  ]);

  assert.deepEqual(earlier.of('lamp', 'f-1')?.data, uploaded);
  assert.equal(earlier.of('desk', 'f-1'), undefined, 'another row does not count');
});

test('lost: the key of a file of a stored row that no stored version shows; a new row loses nothing', () => {
  const earlier = new EarlierFiles(fields, [{ id: 'lamp', data: { cover: uploaded } }]);
  const written = [
    { id: 'lamp', data: { cover: FileValue.pending('f-2').data } },
    { id: 'desk', data: { cover: FileValue.pending('f-3').data } },
  ];

  assert.deepEqual(earlier.lostKeys(written), ['f-2']);
  assert.deepEqual([earlier.isStored('lamp'), earlier.isStored('desk')], [true, false]);
});
