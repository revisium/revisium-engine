import { EngineError } from '../../../engine/foundation/types/index.ts';
import type { Hold } from './store/holds.ts';

export type Info = {
  size?: number;
  mimeType?: string;
  hash?: string;
  fileName?: string;
  width?: number;
  height?: number;
};

export type FileData = Info & { fileId: string; status: 'pending' | 'uploaded'; url: string };

type Described = Info & { fileId: string };

export interface FileMembers {
  members(info: Info): Info;
  filled(info: Info): Info;
}

export class FileValue {
  constructor(
    readonly data: FileData,
    private readonly version: FileMembers,
  ) {}

  static urlOf(fileId: string): string {
    return `/files/${fileId}`;
  }

  static pendingData(file: Described): FileData {
    return { ...file, status: 'pending', url: '' };
  }

  get isPending(): boolean {
    return this.data.status === 'pending';
  }

  get isUploaded(): boolean {
    return this.data.status === 'uploaded';
  }

  uploaded(info: Info): FileValue {
    const described = this.description();

    if (described.hash && this.contradicts(info)) {
      throw new EngineError('exists', `file ${this.data.fileId}: its hash or size is not the one described`);
    }

    const members = this.version.filled({ hash: `sha1:${this.data.fileId}`, ...described, ...info });

    return this.uploadedFrom(this.data, members);
  }

  heldAs(hold: Hold): FileValue {
    return this.uploadedFrom({ fileId: hold.key }, this.version.members(hold.info ?? {}));
  }

  reset(): FileValue {
    return new FileValue(FileValue.pendingData(this.data), this.version);
  }

  sameBytesAs(info: Info): boolean {
    return info.hash === this.data.hash && info.size === this.data.size;
  }

  private uploadedFrom(file: { fileId: string }, members: Info): FileValue {
    const url = FileValue.urlOf(file.fileId);

    return new FileValue({ ...file, status: 'uploaded', url, ...members }, this.version);
  }

  private description(): Info {
    if (this.isPending && this.data.hash) {
      return this.version.members(this.data);
    }

    return {};
  }

  private contradicts(info: Info): boolean {
    const otherHash = !!info.hash && info.hash !== this.data.hash;
    const otherSize = info.size !== undefined && info.size !== this.data.size;

    return otherHash || otherSize;
  }
}
