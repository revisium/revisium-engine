import { EngineError } from '../../../contract.ts';
import type { FileInfo } from '../file/file-document.ts';
import type { Receipt } from '../file/receipt.ts';

// A held key's bytes never change: old revisions name a file by its key.
export function refuseTakenKey(receipt: Receipt, described: FileInfo[], held: FileInfo[], freed: boolean): void {
  const { fileId } = receipt;

  if (described.some((description) => !receipt.sameBytes(description))) {
    throw new EngineError('exists', `file ${fileId}: its hash or size is not the one described`);
  }

  if (held.some((hold) => !receipt.sameBytes(hold))) {
    throw new EngineError('exists', `file ${fileId} is held with another hash or size: write a new file`);
  }

  if (freed) {
    throw new EngineError('exists', `files being deleted by the host: ${fileId}`);
  }
}
