// Jobs without a generation: a step kind (retention's purge, squash, seal) and the index job.
import pg from 'pg';
import type { Job, Kind } from './jobs.ts';
import { indexDone, lockJob, saveStep } from './store/jobs.ts';
import type { Lease } from './store/leases.ts';
import { beginPlain, commit } from '../../foundation/db/store/tx.ts';
import { build, unready } from '../../data/indexes/store/indexes.ts';
import { fence } from '../../versioning/versions/store/versions.ts';
import { SHORT } from '../generations/generation.ts';

// A step kind: its first transaction only takes it out of `new` (a commit's queued run of the same key goes behind it),
// after the writers in flight: a commit that joined the new job has committed before its first step reads Head.
export async function stepped(kind: Kind, c: pg.PoolClient, job: Job) {
  if (job.state === 'new') await fence(c, job.branch, SHORT);
  const out = job.state !== 'new' && (await kind.step!(c, job));
  await saveStep(c, job, out === true);
  return typeof out === 'function' ? out : undefined;
}

// An index job (store/indexes.ts): every unready spec of its table built on this client outside a transaction, under
// the attempt's lease `l`, until, under its row lock, none is left (a save registering one meanwhile waits for that lock,
// or joins this job). No generation: it changes no row. It stays new until it ends.
export async function index(c: pg.PoolClient, job: Job, l: Lease) {
  for (let left = true; left;) {
    for (const name of await unready(c, job.args.tbl)) await build(c, name, l);
    await beginPlain(c);
    await lockJob(c, job.id);
    left = (await unready(c, job.args.tbl)).length > 0;
    if (!left) await indexDone(c, job.id);
    await commit(c);
  }
}
