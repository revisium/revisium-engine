// Usage: pnpm exec tsx test/harness/coverage-gap.ts <old coverage.json> <new coverage.json>  (compact coverage files)
// Lines and branch lines the old suite covers and the new one does not, per file (each is triaged). Branches compare by
// line: the coverage of Node numbers the branches of a file by what ran, so two runs number them differently.
import { readFileSync } from 'node:fs';

type Summary = { uncoveredLines: string[]; uncoveredBranches: string[] };
const [oldFiles, newFiles] = process.argv.slice(2).map((f) => JSON.parse(readFileSync(f, 'utf8')).files);
const lines = (ranges: string[]) =>
  ranges.flatMap((r) => {
    const [from, to = from] = r.split('-').map(Number);
    return Array.from({ length: to - from + 1 }, (_, i) => from + i);
  });
for (const [file, now] of Object.entries<Summary>(newFiles)) {
  const before: Summary = oldFiles[file] ?? { uncoveredLines: [], uncoveredBranches: [] };
  const missed = new Set(lines(before.uncoveredLines));
  const onlyOld = lines(now.uncoveredLines).filter((l) => !missed.has(l));
  const armLines = (bs: string[]) => new Set(bs.map((b) => Number(b.split(':')[0])));
  const old = armLines(before.uncoveredBranches);
  const arms = [...armLines(now.uncoveredBranches)].filter((l) => !old.has(l) && !onlyOld.includes(l));
  if (onlyOld.length || arms.length) console.log(`${file}\n  lines ${onlyOld.join(' ')}\n  branches ${arms.join(' ')}`);
}
