import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { digestOf } from '../format.ts';

// A part written a batch of lines at a time, with its size, line count and checksum as written.
export function openPart(dir: string, entry: Record<string, unknown>) {
  const file = join(dir, entry.path as string);
  const hash = createHash('sha256');
  const out = { ...entry, lines: 0, size: 0, digest: '' };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, '');
  const add = (xs: unknown[]) => {
    const text = xs.map((x) => JSON.stringify(x) + '\n').join('');
    appendFileSync(file, text);
    hash.update(text);
    out.lines += xs.length;
    out.size += Buffer.byteLength(text);
  };
  const done = () => {
    out.digest = digestOf(hash);
    return out;
  };
  return { add, out, done };
}

export type Writer = ReturnType<typeof openPart>;
