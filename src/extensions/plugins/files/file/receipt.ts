import { BLANK_MEMBERS, type FileInfo, type FileMembers } from './file-document.ts';

const MEMBER_NAMES = Object.keys(BLANK_MEMBERS);

export class Receipt {
  readonly members: FileMembers;

  constructor(
    readonly fileId: string,
    reported: FileInfo,
  ) {
    this.members = withImageSize({ ...BLANK_MEMBERS, hash: `sha1:${fileId}`, ...membersIn(reported) });
  }

  sameBytes(other: FileInfo): boolean {
    return other.hash === this.members.hash && other.size === this.members.size;
  }
}

function membersIn(info: FileInfo): FileInfo {
  return Object.fromEntries(Object.entries(info).filter(([name]) => MEMBER_NAMES.includes(name)));
}

function withImageSize(members: FileMembers): FileMembers {
  if (members.mimeType.startsWith('image/')) {
    return members;
  }

  return { ...members, width: 0, height: 0 };
}
