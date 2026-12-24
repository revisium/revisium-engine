// Random chains: `pnpm exec tsx --conditions=@revisium/source test/random/main.ts --seed 7731 [--runs 300] [--chain 212] [--length 40] [--lanes 4]`.
// Each chain runs in a fresh project; a failure is shrunk, its minimal chain written to test/random/failures/
// <seed>-<chain>.ts with the replay command. Prints the named cases the run reached. Lanes: own databases
// (<DATABASE_URL>_r<n>).
import { mkdirSync, writeFileSync } from 'node:fs';
import { print, type Act } from '../dsl/actions.ts';
import { Fail, runChain } from '../dsl/run.ts';
import { closeAll, DB, engine } from '../harness/db.ts';
import { generate } from './generate.ts';
import { shrink } from './shrink.ts';

export type Failure = { seed: number; chain: number; sig: string; message: string; acts: Act[] };

export async function attempt(acts: Act[], url: string): Promise<{ sig: string; message: string } | undefined> {
  try {
    await runChain(acts, { engine: await engine(url), url });
    return undefined;
  } catch (e) {
    return { sig: e instanceof Fail ? e.sig : 'error', message: (e as Error).message };
  }
}

// Chains `from`..`to` - 1 of a seed on one database; the named cases reached are counted into `tags`.
export async function runSeed(seed: number, chains: number[], url: string, tags: Map<string, number>, length = 60) {
  const failures: Failure[] = [];
  for (const chain of chains) {
    const g = generate(seed, chain, length);
    for (const t of g.tags) tags.set(t, (tags.get(t) ?? 0) + 1);
    const failed = await attempt(g.acts, url);
    if (failed) failures.push({ seed, chain, ...failed, acts: g.acts });
  }
  return failures;
}

export function chainCode(f: Failure, acts: Act[]) {
  const body = acts.map((x) => `  ${print(x)},`).join('\n');
  return `// ${f.sig}: ${f.message.split('\n').join('\n// ')}\n// replay: pnpm exec tsx --conditions=@revisium/source test/random/main.ts --seed ${f.seed} --chain ${f.chain}\nimport { chain } from '../../dsl/run.ts';\nimport { batch, commit, copy, deleteTable, diff, draft, draftInfo, fork, head, on, patch, patchMany, put, putMany, refused, remove, removeMany, rename, renameTable, rev, revert, revisions, rows, see, table, tables, branches } from '../../dsl/actions.ts';\n\nchain('random ${f.seed}/${f.chain}', [\n${body}\n]);\n`;
}

async function main() {
  const arg = (flag: string, d?: number) => {
    const i = process.argv.indexOf(flag);
    return i < 0 ? d : Number(process.argv[i + 1]);
  };
  const seed = arg('--seed', 1)!;
  const one = arg('--chain');
  const runs = one === undefined ? arg('--runs', 100)! : 1;
  const lanes = Math.min(arg('--lanes', 4)!, runs);
  const length = arg('--length', 60);
  const started = Date.now();
  console.log(`random: seed ${seed}, ${runs} chains, ${lanes} lanes`);
  const tags = new Map<string, number>();
  const all = Array.from({ length: runs }, (_, i) => one ?? i);
  const urls = Array.from({ length: lanes }, (_, n) => `${DB}_r${n + 1}`);
  const failures = (
    await Promise.all(
      urls.map((u, n) =>
        runSeed(
          seed,
          all.filter((_, i) => i % lanes === n),
          u,
          tags,
          length,
        ),
      ),
    )
  ).flat();
  for (const f of failures) {
    console.log(`  chain ${f.chain} FAILED: ${f.message.split('\n').slice(0, 4).join('\n    ')}`);
    const t = Date.now();
    const { acts, replays } = await shrink(f.acts, f.sig, async (a) => (await attempt(a, urls[0]))?.sig);
    console.log(
      `  shrinking: ${f.acts.length} → ${acts.length} actions, ${replays} replays, ${(Date.now() - t) / 1000} s`,
    );
    mkdirSync(new URL('failures/', import.meta.url), { recursive: true });
    const file = new URL(`failures/${seed}-${f.chain}.ts`, import.meta.url);
    writeFileSync(file, chainCode(f, acts));
    console.log(
      `  replay: pnpm exec tsx --conditions=@revisium/source test/random/main.ts --seed ${seed} --chain ${f.chain}\n  minimal chain: ${file.pathname}`,
    );
  }
  const cases = [...tags].sort().map(([t, n]) => `${t} ${n}`);
  console.log(`named cases reached (chains): ${cases.join('; ')}`);
  console.log(
    `${runs - failures.length} passed, ${failures.length} failed (${((Date.now() - started) / 1000).toFixed(1)} s)`,
  );
  await closeAll();
  process.exit(failures.length ? 1 : 0);
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
