export const KEYWORD = 'x-file';

export type Info = {
  size?: number;
  mimeType?: string;
  hash?: string;
  fileName?: string;
  width?: number;
  height?: number;
};

export type File = { fileId: string; status: 'pending' | 'uploaded'; url: string } & Info;

const member = (id: string) => ({ type: 'string', 'x-id': id });

const FILE_1 = {
  'x-definition': { version: 1 },
  [KEYWORD]: true,
  'x-id': 'file',
  type: 'object',
  additionalProperties: false,
  required: ['fileId', 'status', 'url'],
  properties: {
    fileId: member('file.id'),
    status: { ...member('file.status'), enum: ['pending', 'uploaded'] },
    url: member('file.url'),
  },
};

const FILE_2 = {
  ...FILE_1,
  'x-definition': { version: 2 },
  required: [...FILE_1.required, 'size', 'mimeType', 'hash'],
  properties: {
    ...FILE_1.properties,
    size: { type: 'integer', default: 0, 'x-id': 'file.size' },
    mimeType: { ...member('file.mime'), default: '' },
    hash: { ...member('file.hash'), default: '' },
  },
};

const FILE_3 = {
  ...FILE_2,
  'x-definition': { version: 3 },
  required: [...FILE_2.required, 'fileName', 'width', 'height'],
  properties: {
    ...FILE_2.properties,
    fileName: { ...member('file.name'), default: '' },
    width: { type: 'integer', default: 0, 'x-id': 'file.width' },
    height: { type: 'integer', default: 0, 'x-id': 'file.height' },
  },
};

export const DOCUMENTS = [FILE_1, FILE_2, FILE_3];

const BLANK_2: Info = { size: 0, mimeType: '', hash: '' };

export const BLANKS: Info[] = [{}, BLANK_2, { ...BLANK_2, fileName: '', width: 0, height: 0 }];

export function ownMembers(blank: Info, x: Info): Info {
  return Object.fromEntries(Object.entries(x).filter(([k]) => k in blank));
}
