// Storage owned by plugins (contract/storage.ts): what `init` runs for each owner, every owner checked before any runs,
// and the check an engine makes once before its first call and its worker's first job.
import pg from 'pg';
import { EngineError } from '../../foundation/types/types.ts';
import type { Storage } from './storage.ts';
import type { Kind } from '../jobs/jobs.ts';
import { insertJob } from '../jobs/store/jobs.ts';
import { type Q, ENGINE, FORMAT, SNAPSHOT, ownedStep, stamp, stamps, transaction } from '../../foundation/db/index.ts';

const refused = (why: string) => new EngineError('unsupported', why);

// Owners of one name, or one named like the engine's own stamp, cannot share the `format` table: `create` fails.
export function distinct(storages: Storage[]) {
  const names = [ENGINE, ...storages.map((s) => s.name)];
  if (new Set(names).size < names.length) throw refused(`owners of tables share a name: ${names.join(', ')}`);
}

// In `init`'s transaction: every owner checked against its stamp first (any refusal: nothing has run), then, in order,
// its DDL (no stamp) or its upgrade steps (a lower stamp), and its stamp raised.
export async function upgradeOwners(q: Q, storages: Storage[], found: Map<string, number>) {
  const stranger = [...found.keys()].find((o) => o !== ENGINE && !storages.some((s) => s.name === o));
  if (stranger) throw refused(`the database has tables of owner ${stranger}, which this engine was created without`);
  const runs = storages.map((s) => ({ s, steps: stepsOf(s, found.get(s.name)) }));
  for (const { s, steps } of runs.filter((r) => r.steps.length)) {
    for (const step of steps) await ownedStep(q, step);
    await stamp(q, s.name, s.format);
  }
}

// What an owner's stamp asks for: its DDL, the upgrade steps from the stamp to its format, or nothing.
function stepsOf(s: Storage, stamped: number | undefined): string[] {
  if (stamped === undefined) return [s.ddl];
  if (stamped > s.format)
    throw refused(`owner ${s.name} is in format ${stamped}; this engine reads format ${s.format}`);
  const from = Array.from({ length: s.format - stamped }, (_, i) => stamped + i);
  const missing = from.find((n) => s.upgrades?.[n] === undefined);
  if (missing !== undefined) throw refused(`owner ${s.name} has no upgrade step from format ${missing}`);
  return from.map((n) => s.upgrades![n]);
}

// The check at first use: the stamps equal the engine's own set (its format and each owner's, none more), else every
// call is refused and the worker takes no job. Read by each use until one passes; only a pass is kept, and `init` and
// `reset` clear it after their commit.
export function firstUse(db: pg.Pool, storages: Storage[]) {
  const own = [[ENGINE, FORMAT], ...storages.map((s) => [s.name, s.format])].map(String).sort();
  let passed = false;
  return {
    async ready() {
      if (passed) return;
      const stamped = [...((await transaction(db, stamps, SNAPSHOT)) ?? [])].map(String).sort();
      if (String(stamped) !== String(own))
        throw refused(`the database's formats [${stamped.join('; ')}] are not this engine's [${own.join('; ')}]: init`);
      passed = true;
    },
    void: () => (passed = false), // `init` and `reset`
  };
}

// An upkeep step is a keyed job of kind `owner`, so queueing it twice while it is new queues it once.
export const queueOwnerStep = (q: Q, branch: number, owner: string, step: string) =>
  insertJob(q, branch, { kind: 'owner', key: `${owner}-${step}`, args: { owner, step } });

// Job kind `owner` (args `{ owner, step }`): an owner's upkeep step, one call per transaction until it is done. The step
// of an owner this engine lacks fails and is retried like any step error (the first-use check refuses such an engine).
export const ownerKind = (storages: Storage[]): Kind => ({
  step(c, job) {
    const step = storages.find((s) => s.name === job.args.owner)?.jobs?.[job.args.step];
    if (!step) throw refused(`no upkeep step ${job.args.step} of owner ${job.args.owner} in this engine`);
    return step(c, job);
  },
});
