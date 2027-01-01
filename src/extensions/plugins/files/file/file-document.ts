export const KEYWORD = 'x-file';

export type FileMembers = {
  size: number;
  mimeType: string;
  hash: string;
  fileName: string;
  width: number;
  height: number;
};

export type FileInfo = Partial<FileMembers>;

export type FileData = FileMembers & { fileId: string; status: 'pending' | 'uploaded'; url: string };

export const BLANK_MEMBERS: FileMembers = { size: 0, mimeType: '', hash: '', fileName: '', width: 0, height: 0 };

const member = (id: string) => ({ type: 'string', 'x-id': id });

export const FILE_DOCUMENT = {
  'x-definition': { version: 1 },
  [KEYWORD]: true,
  'x-id': 'file',
  type: 'object',
  additionalProperties: false,
  required: ['fileId', 'status', 'url', 'size', 'mimeType', 'hash', 'fileName', 'width', 'height'],
  properties: {
    fileId: member('file.id'),
    status: { ...member('file.status'), enum: ['pending', 'uploaded'] },
    url: member('file.url'),
    size: { type: 'integer', default: 0, 'x-id': 'file.size' },
    mimeType: { ...member('file.mime'), default: '' },
    hash: { ...member('file.hash'), default: '' },
    fileName: { ...member('file.name'), default: '' },
    width: { type: 'integer', default: 0, 'x-id': 'file.width' },
    height: { type: 'integer', default: 0, 'x-id': 'file.height' },
  },
};
