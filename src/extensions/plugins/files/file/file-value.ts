import { randomUUID } from 'node:crypto';
import { BLANK_MEMBERS, type FileData, type FileInfo } from './file-document.ts';
import { Receipt } from './receipt.ts';

export class FileValue {
  constructor(readonly data: FileData) {}

  static pending(fileId?: string): FileValue {
    return new FileValue({ ...BLANK_MEMBERS, fileId: fileId || randomUUID(), status: 'pending', url: '' });
  }

  static uploaded(receipt: Receipt): FileValue {
    const { fileId } = receipt;

    return new FileValue({ fileId, status: 'uploaded', url: `/files/${fileId}`, ...receipt.members });
  }

  get isUploaded(): boolean {
    return this.data.status === 'uploaded';
  }

  description(): FileInfo | undefined {
    if (this.data.status === 'pending' && this.data.hash) {
      return this.data;
    }

    return undefined;
  }

  receiptOfUpload(reported: FileInfo): Receipt {
    return new Receipt(this.data.fileId, { ...this.description(), ...reported });
  }

  describedPending(): FileValue {
    return new FileValue({ ...this.data, status: 'pending', url: '' });
  }
}
