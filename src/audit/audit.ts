// The audit module (exported from the package root), a recorder (contract/facts.ts) that keeps
// who did what in tables of its own (store/schema.sql). `create(url, plugins, { audit: audit({ level }) })`; the handles
// get an `audit` member: `log`, `blame`, `history`, `editors` and `digests` on every handle, the settings on the root.
// Levels `off`, `admin`, `changes` and `edits` (who wrote each row, kept for a window: 90 days by default).
import { readFileSync } from 'node:fs';
import { EngineError, type At, type Page, type Paging } from '../engine/foundation/types/types.ts';
import {
  LIMIT,
  pageOf,
  type CallInfo,
  type Ctx,
  type Fact,
  type Q,
  type Recorder,
  type Storage,
} from '../plugins/authoring.ts';
import { journal, type By, type Edit, type Event, type Filter, type Journal } from './store/journal.ts';
import { edits, type Blame, type Editors, type Edits, type Keep, type Revision, type Writer } from './store/edits.ts';
export type { Blame, By, Editors, Keep, Revision, Writer };
import { reads, type Reads } from './store/reads.ts';

export type Level = 'off' | 'admin' | 'changes' | 'edits';
const LEVELS: Level[] = ['off', 'admin', 'changes', 'edits'];
const [ADMIN, CHANGES, EDITS] = [1, 2, 3];

export type AuditEvent = {
  id: string;
  recordedAt: string;
  by: By;
  op: string;
  level: Level;
  branch?: string;
  rev?: string;
  job?: string;
  request?: string;
  detail?: Record<string, unknown>;
};
// `from`, `until`: ISO times, [from, until); `table`: the schema events naming it.
export type LogFilter = Paging & Omit<Filter, 'level' | 'after'> & { level?: Level };
export type HistoryItem = Blame & { rev: string | null; kind: 'added' | 'changed' | 'removed'; updatedAt: string };
// What the cut left of the edits of one day (UTC), branch, actor and table: how many edits and rows.
export type Digest = { day: string; branch: string; by: By; table: string; calls: number; rows: number };
// `from`, `until`: days (UTC), [from, until).
export type DigestFilter = Paging & Pick<Filter, 'actor' | 'branch' | 'from' | 'until'>;
// The `audit` member of a project handle (an engine created with the module): the project's events and writers.
export type AuditApi = {
  log(f?: LogFilter): Promise<Page<AuditEvent>>; // newest first
  blame(at: At, table: string, id: string): Promise<Blame | null>;
  history(at: At, table: string, id: string, opts?: Paging): Promise<Page<HistoryItem>>;
  editors(at: At): Promise<Editors>;
  digests(f?: DigestFilter): Promise<Page<Digest>>;
};
// The root's: the same, `log` also of another project by its number (a purged one's: the number its purge event names),
// and the settings.
export type AuditAdmin = Omit<AuditApi, 'log'> & {
  log(f?: LogFilter & { project?: number }): Promise<Page<AuditEvent>>;
  level(): Promise<Level>;
  setLevel(level: Level): Promise<void>;
  eraseActor(id: string): Promise<{ records: number }>;
  // the windows of events and edits (each given), stored and shared by every engine of the database
  setKeep(keep: Partial<Keep>): Promise<void>;
  keep(): Promise<Keep>;
  // one step of the cut (the edits out of their window, a purged project's; then the events): done when none is left
  cut(): Promise<{ done: boolean }>;
};

// The recorded ops: the level from which each is recorded and the named arguments its event keeps (null: not recorded).
type Detail = (a: any[], now: { was: Level; records?: number }) => object | null;
const branch: Detail = (a) => ({ branch: a[0] });
const table: Detail = (a) => ({ branch: a[0], table: a[1] });
const named: Detail = (a) => ({ name: a[0] });
const definition: Detail = (a) => ({ branch: a[0], name: typeof a[1] === 'string' ? a[1] : a[1]?.name });
const OPS: Record<string, [number, Detail]> = {
  createProject: [ADMIN, named],
  deleteProject: [ADMIN, named],
  restoreProject: [ADMIN, named],
  purgeProject: [ADMIN, named],
  fork: [ADMIN, (a) => ({ branch: a[0], from: a[1] })],
  deleteBranch: [ADMIN, branch],
  restoreBranch: [ADMIN, branch],
  purgeBranch: [ADMIN, branch],
  pin: [ADMIN, (a) => ({ rev: a[0], name: a[1] })],
  unpin: [ADMIN, (a) => ({ rev: a[0] })],
  setRetention: [ADMIN, (a) => ({ policy: a[0], branch: a[1]?.branch })],
  forgetRequests: [ADMIN, (a) => ({ before: a[0] })],
  forgetFreed: [ADMIN, (a) => ({ keys: a[0] })],
  'audit.setLevel': [ADMIN, (a, now) => ({ from: now.was, to: a[0] })],
  'audit.eraseActor': [ADMIN, (_, now) => ({ records: now.records })], // never the id
  'audit.setKeep': [ADMIN, (a) => ({ events: a[0]?.events, edits: a[0]?.edits })],
  'audit.cut': [ADMIN, () => ({})],
  commit: [CHANGES, (a) => ({ branch: a[0], message: a[1]?.message })],
  publishChangeSet: [CHANGES, (a) => ({ branch: a[0], name: a[1], message: a[2]?.message })],
  revert: [CHANGES, branch],
  dropChangeSet: [CHANGES, (a) => (a[2]?.revert ? { branch: a[0], name: a[1] } : null)],
  merge: [CHANGES, (a) => ({ branch: a[0], from: a[1] })],
  import: [CHANGES, (a) => ({ branch: a[0], digest: a[2] })],
  apply: [CHANGES, (a) => ({ branch: a[0], digest: a[2] })],
  migrate: [CHANGES, branch],
  setSchema: [CHANGES, table],
  patchSchema: [CHANGES, table],
  createDefinition: [CHANGES, definition],
  setDefinition: [CHANGES, definition],
  patchDefinition: [CHANGES, definition],
  deleteDefinition: [CHANGES, definition],
  createTable: [CHANGES, table],
  renameTable: [CHANGES, (a) => ({ branch: a[0], table: a[1], to: a[2] })],
  deleteTable: [CHANGES, table],
  upgrade: [CHANGES, branch],
  patchMany: [CHANGES, table],
  removeMany: [CHANGES, table],
  ensureIndex: [CHANGES, (a) => ({ table: a[0], path: a[1] })],
  cancelJob: [CHANGES, (a) => ({ job: a[0] })],
};
type JobFact = Extract<Fact, { kind: 'job' }>;
// A job's phases are `changes`; a recompute's only when it fails (its queue and switch: `edits`); a squash's queue
// `admin`, as its squash is, so that the squash names its requester.
const phaseLevel = (f: JobFact) =>
  f.jobKind === 'recompute' && f.phase !== 'failed' ? EDITS : f.jobKind === 'squash' ? ADMIN : CHANGES;
const dry = (call: CallInfo) => call.args.some((a) => (a as { dry?: unknown } | null)?.dry === true);

// The events of a call (its own, if its op is recorded at `level`, with what its facts tell) or of a job's step (none of
// its own): one per job phase and per squash.
function eventsOf(call: CallInfo, facts: Fact[], level: number, now: Parameters<Detail>[1]): Event[] {
  if (dry(call)) return [];
  const [from, detail] = (!call.job && OPS[call.op]) || [];
  const kept = from !== undefined && from <= level && detail!(call.args, now);
  const events: Event[] = kept ? [callEvent(call, facts, from!, kept)] : [];
  for (const f of facts) {
    if (f.kind === 'job' && phaseLevel(f) <= level)
      events.push({
        op: 'job',
        level: phaseLevel(f),
        branch: f.branch,
        job: f.job,
        detail: { kind: f.jobKind, phase: f.phase },
      });
    if (f.kind === 'squash' && ADMIN <= level)
      events.push({ op: 'squash', level: ADMIN, branch: f.branch, job: call.job, detail: { removed: f.removed } });
  }
  return events;
}
// A call's event: the project a lifecycle call acted on, the branch and revision its facts name, their fields in its detail.
function callEvent(call: CallInfo, facts: Fact[], level: number, detail: object): Event {
  const told = facts.filter((f) => f.kind !== 'job' && f.kind !== 'squash' && f.kind !== 'rows');
  const scope = told.find((f) => f.kind === 'scope');
  const branch = told.find((f) => 'branch' in f && typeof f.branch === 'number') as { branch: number } | undefined;
  const rev = told.find((f) => f.kind === 'commit')?.rev;
  const fields = told.map(({ kind: _, branch: __, ...rest }: any) => rest);
  const job = call.op === 'cancelJob' ? String(call.args[0]) : undefined;
  return {
    op: call.op,
    level,
    project: scope?.project ?? call.project,
    branch: branch?.branch,
    rev,
    job,
    detail: Object.assign(detail, ...fields),
  };
}

// The rows a call or a job's step wrote: one edit per branch, table and op (the fact's own, else the call's; table-wide
// when any of its facts is).
function editsOf(call: CallInfo, facts: Fact[]): Edit[] {
  const merged = new Map<string, Edit>();
  for (const f of facts) {
    if (f.kind !== 'rows') continue;
    const op = f.op ?? call.op;
    const edit = merged.get(`${f.branch} ${f.table} ${op}`);
    if (edit) Object.assign(edit, { uids: edit.uids && f.uids && [...edit.uids, ...f.uids], n: edit.n + f.n });
    else merged.set(`${f.branch} ${f.table} ${op}`, { branch: f.branch, tbl: f.table, op, uids: f.uids, n: f.n });
  }
  return [...merged.values()];
}

// A level a host may set now.
function settable(level: unknown): number {
  const n = LEVELS.indexOf(level as Level);
  if (n < 0) throw new EngineError('invalid_data', `no audit level ${String(level)}: off, admin, changes or edits`);
  return n;
}
// The windows a host may set, each given: '<n>d', '<n>h', '<n>m', '<n>s', or null (forever).
function settableKeep(keep: Partial<Keep> = {}): Partial<Keep> {
  const bad = [keep.events, keep.edits].find((w) => w != null && !(typeof w === 'string' && /^\d+[dhms]$/.test(w)));
  if (bad !== undefined)
    throw new EngineError('invalid_data', `no window ${JSON.stringify(bad)}: '<n>d', '<n>h', '<n>m', '<n>s' or null`);
  return keep;
}
const HOUR = 3_600_000;

export function audit(o: { level?: Level; keep?: Partial<Keep> } = {}): Recorder<AuditApi, AuditAdmin> {
  let level = settable(o.level ?? 'changes');
  const fallback: Keep = { events: null, edits: '90d', ...settableKeep(o.keep) }; // with no window stored
  const erased = new WeakMap<Q, number>(); // the records an erase hid, by its transaction's client, for its event
  let cutQueued = 0; // when this engine last queued the cut (from a commit, at most hourly)
  const cutOnce = async (store: Edits) => store.cut(await store.windows(fallback)); // the cut's one step
  const storage: Storage<Journal & Edits & Reads> = {
    name: 'audit',
    format: 1,
    ddl: readFileSync(new URL('./store/schema.sql', import.meta.url), 'utf8'),
    open: (q, p) => ({ ...journal(q, erased), ...edits(q, p), ...reads(q, p!) }),
    jobs: { cut: (c) => cutOnce(edits(c)) },
  };
  return {
    storage,
    takes: (kind) => (kind === 'rows' ? level >= EDITS : level > 0),
    async record(q, call, facts, queue) {
      const at = call.op === 'audit.setLevel' ? Math.max(level, ADMIN) : level; // also the change from or to `off`
      const events = eventsOf(call, facts, at, { was: LEVELS[level], records: erased.get(q) });
      const written = editsOf(call, facts);
      if (events.length || written.length) await journal(q, erased).keep(call, events, written);
      const commit = facts.find((f) => f.kind === 'commit');
      if (commit && Date.now() - cutQueued > HOUR) {
        cutQueued = Date.now();
        await queue(commit.branch, 'cut');
      }
    },
    // oxlint-disable-next-line no-restricted-properties -- the plugin API's query, not SQL
    api: ({ query, call, read: at, project: name }) => {
      const read = (project: number | string, { limit = LIMIT, ...f }: LogFilter) =>
        query(async (own) => {
          const n = Math.min(limit, 500);
          const filter: Filter = { ...f, level: f.level === undefined ? undefined : LEVELS.indexOf(f.level) };
          const rows = await own(storage).log(project, filter, n);
          return pageOf<AuditEvent>(rows, n, (last) => last.id);
        });
      const log = (f: LogFilter = {}) => read(name, f);
      // A table's uid at the point (not_found as a read's).
      const uidAt = async (ctx: Ctx, table: string) => {
        const found = (await ctx.tables()).find((t) => t.name === table);
        if (!found) throw new EngineError('not_found', `no table ${table}`);
        return found.uid;
      };
      const blame = (point: At, table: string, id: string): Promise<Blame | null> =>
        at(point, async (ctx) => {
          const tbl = await uidAt(ctx, table);
          const [row] = await ctx.own(storage).dated(tbl, [id]);
          return row ? (await ctx.own(storage).writers(tbl, [row]))[0] : null;
        });
      const history = (point: At, table: string, id: string, { after, limit = LIMIT }: Paging = {}) =>
        at(point, async (ctx): Promise<Page<HistoryItem>> => {
          const n = Math.min(limit, 500);
          const tbl = await uidAt(ctx, table);
          const versions = await ctx.own(storage).versions(tbl, id, after, n + 1);
          const shown = await ctx.own(storage).writers(tbl, versions);
          const items = versions.map(({ rev, kind, updatedAt }, i) => ({ rev, kind, updatedAt, ...shown[i] }));
          return pageOf(items, n, (last) => last.rev ?? String(ctx.p.rev)); // the Draft's entry: after its revision
        });
      const editors = (point: At) => at(point, (ctx) => ctx.own(storage).editors());
      // a page's cursor: how many digests it and the pages before it held
      const digests = ({ after, limit = LIMIT, ...f }: DigestFilter = {}) =>
        query(async (own): Promise<Page<Digest>> => {
          const [skip, n] = [Number(after ?? 0), Math.min(limit, 500)];
          return pageOf(await own(storage).digests(name, f, skip, n), n, () => String(skip + n));
        });
      const project: AuditApi = { log, blame, history, editors, digests };
      const engine: AuditAdmin = {
        ...project,
        log: ({ project, ...f }: LogFilter & { project?: number } = {}) => read(project ?? name, f),
        level: async () => LEVELS[level],
        async setLevel(to) {
          // checked in its transaction's body, which a replay of a stored request skips; set once that transaction has
          // committed. So a failed change keeps nothing, and a replay never undoes a later change.
          let next: number | undefined;
          await call(async () => void (next = settable(to)));
          if (next !== undefined) level = next;
        },
        async eraseActor(id) {
          if (typeof id !== 'string' || id === '')
            throw new EngineError('invalid_data', 'an actor id is a non-empty string');
          return { records: await call((own) => own(storage).erase(id)) };
        },
        async setKeep(keep) {
          const given = settableKeep(keep);
          await call((own) => own(storage).setWindows(given));
        },
        keep: () => query((own) => own(storage).windows(fallback)),
        cut: async () => ({ done: await call((own) => cutOnce(own(storage))) }),
      };
      return { project, engine };
    },
  };
}
