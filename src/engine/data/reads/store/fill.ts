export type Read<T> = (n: number) => Promise<T[]>;

// Reads in turn, each for what the page still lacks, until it is full.
export async function fillPage<T>(take: number, reads: Read<T>[]): Promise<T[]> {
  const out: T[] = [];
  for (const read of reads) {
    if (out.length < take) {
      out.push(...(await read(take - out.length)));
    }
  }

  return out;
}
