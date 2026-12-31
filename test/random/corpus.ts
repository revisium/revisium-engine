// The fixed random corpus (`pnpm run test:random`, the nightly workflow): the seeds in seeds.json, each in a test file
// of its own (`seed-<seed>.test.ts`), so that the seeds run in parallel lanes. A failure names its replay command;
// shrinking is for `test/random/main.ts`.
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'vitest';
import { DB } from '../harness/db.ts';
import { runSeed } from './main.ts';

const seeds: [number, number][] = JSON.parse(readFileSync(new URL('seeds.json', import.meta.url), 'utf8')).seeds;
const files = readdirSync(new URL('.', import.meta.url));

export function corpus(seed: number): void {
  const missing = seeds.filter(([s]) => !files.includes(`seed-${s}.test.ts`)).map(([s]) => s);
  if (missing.length) throw new Error(`seeds of seeds.json without a test file: ${missing.join(', ')}`);
  const chains = seeds.find(([s]) => s === seed)?.[1];
  if (chains === undefined) throw new Error(`seed ${seed} is not in seeds.json`);
  test(`random seed ${seed}: ${chains} chains`, async () => {
    const failures = await runSeed(seed, [...Array(chains).keys()], DB, new Map());
    if (failures.length)
      throw new Error(
        failures
          .map(
            (f) =>
              `chain ${f.chain}: ${f.message}\n  replay: pnpm exec tsx --conditions=@revisium/source test/random/main.ts --seed ${seed} --chain ${f.chain}`,
          )
          .join('\n'),
      );
  });
}
