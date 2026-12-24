// The fixed random corpus of `npm test`: chains of the seeds in seeds.json (RANDOM_SEEDS="seed:chains,…" overrides),
// one test per seed. A failure names its replay command; shrinking is for `test/random/main.ts`.
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { DB } from '../harness/db.ts';
import { runSeed } from './main.ts';

const fixed: [number, number][] = JSON.parse(readFileSync(new URL('seeds.json', import.meta.url), 'utf8')).seeds;
const seeds = process.env.RANDOM_SEEDS?.split(',').map((s) => s.split(':').map(Number) as [number, number]) ?? fixed;

for (const [seed, chains] of seeds)
  void test(`random seed ${seed}: ${chains} chains`, async () => {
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
