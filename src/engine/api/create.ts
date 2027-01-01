import type { Engine, Hook } from '../foundation/types/index.ts';
import { pool } from '../foundation/db/index.ts';
import {
  firstUse,
  type ApiOf,
  type AuditOf,
  type Plugin,
  type Recorder,
  type RootOf,
} from '../runtime/plugin-host/index.ts';
import { Worker, control } from '../runtime/jobs/index.ts';
import { generationHandler } from '../runtime/generations/index.ts';
import { writeTransaction } from '../versioning/call-context/index.ts';
import { jobHandlers, jobKinds } from './job-kinds.ts';
import { lifecycle } from './lifecycle.ts';
import { compose } from './compose/compose.ts';
import { admin } from './handles/admin.ts';
import { DEFAULT, scoped } from './handles/project.ts';

const SCAN_LIMIT = 10_000;
const LEASE = 10_000;

type Options<Rec> = {
  worker?: boolean;
  scanLimit?: number;
  admit?: Hook;
  workerUrl?: string;
  lease?: number;
  audit?: Rec;
};

type Typed<P extends readonly Plugin[], Rec> = Engine<
  ApiOf<P> & AuditOf<Rec, 'project'>,
  RootOf<P> & AuditOf<Rec, 'engine'>
>;

export function create<const P extends readonly Plugin[] = [], Rec extends Recorder | undefined = undefined>(
  databaseUrl: string,
  plugins?: P,
  o: Options<Rec> = {},
): Typed<P, Rec> {
  const hook = hostHook(o);
  const db = pool(databaseUrl);
  const jobs = o.workerUrl ? pool(o.workerUrl) : db;
  const parts = compose(db, [...(plugins ?? [])], o.audit);
  const { kinds, steps } = jobKinds(parts);
  const checked = firstUse(db, parts.storages);
  const lease = o.lease ?? LEASE;
  const worker = new Worker(
    jobs,
    jobHandlers(generationHandler(parts, kinds), steps),
    { upkeep: parts.upkeep, rec: o.audit },
    { on: o.worker ?? true, lease, ready: checked.ready },
  );
  const work = control(db, worker, (fn) => writeTransaction(db, fn), kinds);
  const core = { ...parts, work, scanLimit: o.scanLimit ?? SCAN_LIMIT, lease, admit: admission(checked, hook) };
  const handle = scoped(core, DEFAULT, 'default', admin(core));
  return Object.assign(handle, lifecycle({ db, jobs, worker, checked }, parts)) as Typed<P, Rec>;
}

// Read once, before anything starts, and called on the options it came with, as a method of them.
function hostHook(o: { admit?: Hook }): Hook | undefined {
  const admit = o.admit;
  if (!admit) {
    return undefined;
  }
  return (call) => admit.call(o, call);
}

// Every call: the stamps checked (once), then the host's hook.
function admission(checked: ReturnType<typeof firstUse>, hook?: Hook): Hook {
  return async (call) => {
    await checked.ready();
    return hook?.(call) ?? true;
  };
}
