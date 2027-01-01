import { pointer, type Asset, type Node } from '../../../contract.ts';
import { FileFields, type PlacedFile } from '../rows/file-fields.ts';

export function fileAssets(nodes: Node[], data: unknown): Asset[] {
  return new FileFields(nodes).placed(data).map(assetOf);
}

function assetOf({ file, at }: PlacedFile): Asset {
  return {
    key: file.fileId,
    fileId: file.fileId,
    digest: file.hash ?? '',
    size: file.size ?? 0,
    mimeType: file.mimeType ?? '',
    url: file.url,
    at: pointer(at),
  };
}
