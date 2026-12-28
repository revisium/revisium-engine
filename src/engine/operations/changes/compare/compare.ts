import type { At, CompareOptions } from '../../../foundation/types/index.ts';
import { LIMIT } from '../../../foundation/kit/index.ts';
import { type Q, type Scope, SNAPSHOT_FNS, point, transaction } from '../../../foundation/db/index.ts';
import { candidates, changeRanges, oneSided, oneSidedRows } from '../../../versioning/versions/index.ts';
import { entriesOf, type Found } from './entries.ts';
import { readingOf, type Reading, type Span, type Uses } from './reading.ts';
import { ONE_SIDED, batchSize, firstOf, following, past, type Position, type Walk } from './walk.ts';

type Scan = Walk & { tbls: string[] | null; skip: string[] };

type Paged = { limit: number; after?: string };

export function compare(engine: Uses, s: Scope, span: { from: At; to: At }, o?: CompareOptions) {
  return transaction(
    engine.db,
    async (c) => comparePoints(engine, c, { from: await point(c, s, span.from), to: await point(c, s, span.to) }, o),
    SNAPSHOT_FNS,
  );
}

async function comparePoints(engine: Uses, q: Q, span: Span, o: CompareOptions = {}) {
  const { reading, tbls } = await readingOf(engine, q, span, o.tables);
  const walk = { ranges: await changeRanges(q, span.from, span.to), sided: await oneSided(q, span.from, span.to) };
  const scan = { ...walk, tbls, skip: walk.sided.map((t) => t.tbl) };
  return pageOf(reading, scan, { limit: o.limit ?? LIMIT, after: o.after });
}

// Candidates in index order, in batches until one entry more than `limit`, the end, or 20 × limit candidates examined.
async function pageOf(reading: Reading, scan: Scan, { limit, after }: Paged) {
  const budget = 20 * limit;
  const out: Found[] = [];
  let pos: Position | null = after ? JSON.parse(after) : firstOf(scan);
  for (let examined = 0; pos && out.length <= limit && examined < budget;) {
    const size = Math.min(budget - examined, batchSize(limit + 1 - out.length, examined, out.length));
    const cs = await candidatesAt(reading, scan, pos, size);
    examined += cs.length;
    out.push(...(await entriesOf(reading, pos, cs)));
    pos = cs.length === size ? past(pos, cs.at(-1)!) : following(scan, pos);
  }

  const page = out.slice(0, limit);
  const next = out.length > limit ? page.at(-1)!.at : pos;
  const items = page.map(({ key: _, at: __, ...e }) => e);
  return next ? { items, next: JSON.stringify(next) } : { items };
}

function candidatesAt(reading: Reading, scan: Scan, p: Position, size: number) {
  const { q, from, to } = reading;
  if (p.pass === ONE_SIDED) {
    return oneSidedRows(q, scan.sided, { after: p.after, tbls: scan.tbls, n: size });
  }

  const range = scan.ranges.find((r) => r.ancestor === p.ancestor);
  return range
    ? candidates(q, { from, to }, range, { pass: p.pass, after: p.after, tbls: scan.tbls, skip: scan.skip, n: size })
    : Promise.resolve([]);
}
