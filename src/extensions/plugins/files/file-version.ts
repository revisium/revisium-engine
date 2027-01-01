import { randomUUID } from 'node:crypto';
import { BLANK_MEMBERS, DOCUMENT } from './file-documents.ts';
import { FileValue, type FileData, type FileMembers, type Info } from './file-value.ts';

export class FileVersion implements FileMembers {
  readonly document: object = DOCUMENT;

  private readonly blank: Info = BLANK_MEMBERS;

  members(info: Info): Info {
    return Object.fromEntries(Object.entries(info).filter(([key]) => key in this.blank));
  }

  filled(info: Info): Info {
    return this.members({ ...this.blank, ...info });
  }

  value(data: FileData): FileValue {
    return new FileValue(data, this);
  }

  pending(fileId?: string): FileValue {
    const blank = { ...this.blank, fileId: fileId || randomUUID() };

    return new FileValue(FileValue.pendingData(blank), this);
  }
}
