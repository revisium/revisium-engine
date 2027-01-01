import { fields, map, type Field, type Node, type Path } from '../../../contract.ts';
import { KEYWORD, type FileData } from '../file/file-document.ts';

export type EachFile = (file: FileData, at: Path) => FileData;

export type PlacedFile = { file: FileData; at: Path };

export class FileFields {
  private readonly places: Field[];

  constructor(nodes: Node[]) {
    this.places = fields(nodes, KEYWORD);
  }

  get any(): boolean {
    return this.places.length > 0;
  }

  replace(data: unknown, fn: EachFile): unknown {
    let replaced = data;

    for (const place of this.places) {
      replaced = map(replaced, place.keys, (value, at) => replaceFile(value, at, fn));
    }

    return replaced;
  }

  placed(data: unknown): PlacedFile[] {
    const found: PlacedFile[] = [];

    this.replace(data, (file, at) => {
      found.push({ file, at });
      return file;
    });

    return found;
  }

  list(data: unknown): FileData[] {
    return this.placed(data).map((placed) => placed.file);
  }
}

function replaceFile(value: unknown, at: Path, fn: EachFile): unknown {
  if (value && typeof value === 'object') {
    return fn(value as FileData, at);
  }

  return value;
}
