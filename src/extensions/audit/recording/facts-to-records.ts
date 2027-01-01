import type { CallInfo, Fact } from '../../contract.ts';
import { ADMIN, CHANGES, EDITS } from '../levels.ts';
import { OPS, type Detail } from './recorded-ops.ts';
import type { Edit, Event } from '../store/journal.ts';

type JobFact = Extract<Fact, { kind: 'job' }>;

type Now = Parameters<Detail>[1];

// A call's own event, if its op is recorded at `level` (a job's step has none), then one per job phase and per squash.
export function eventsOf(call: CallInfo, facts: Fact[], level: number, now: Now): Event[] {
  if (isDry(call)) {
    return [];
  }
  return [...callEvents(call, facts, level, now), ...facts.flatMap((f) => factEvents(call, f, level))];
}

// One edit per branch, table and op (the fact's own, else the call's), table-wide when any of its facts is.
export function editsOf(call: CallInfo, facts: Fact[]): Edit[] {
  const merged = new Map<string, Edit>();
  for (const f of facts) {
    if (f.kind !== 'rows') {
      continue;
    }
    const op = f.op ?? call.op;
    const key = `${f.branch} ${f.table} ${op}`;
    const edit = merged.get(key);
    if (edit) {
      Object.assign(edit, { uids: edit.uids && f.uids && [...edit.uids, ...f.uids], n: edit.n + f.n });
    } else {
      merged.set(key, { branch: f.branch, tbl: f.table, op, uids: f.uids, n: f.n });
    }
  }
  return [...merged.values()];
}

function isDry(call: CallInfo): boolean {
  return call.args.some((a) => (a as { dry?: unknown } | null)?.dry === true);
}

function callEvents(call: CallInfo, facts: Fact[], level: number, now: Now): Event[] {
  const recorded = call.job ? undefined : OPS[call.op];
  if (!recorded || recorded[0] > level) {
    return [];
  }
  const [from, detail] = recorded;
  const kept = detail(call.args, now);
  return kept ? [callEvent(call, facts, from, kept)] : [];
}

// The project a lifecycle call acted on, the branch and revision its facts name, their fields in its detail.
function callEvent(call: CallInfo, facts: Fact[], level: number, detail: object): Event {
  const told = facts.filter((f) => f.kind !== 'job' && f.kind !== 'squash' && f.kind !== 'rows');
  const scope = told.find((f) => f.kind === 'scope');
  const branch = told.find((f) => 'branch' in f && typeof f.branch === 'number') as { branch: number } | undefined;
  const fields = told.map(({ kind: _, branch: __, ...rest }: any) => rest);
  return {
    op: call.op,
    level,
    project: scope?.project ?? call.project,
    branch: branch?.branch,
    rev: told.find((f) => f.kind === 'commit')?.rev,
    job: call.op === 'cancelJob' ? String(call.args[0]) : undefined,
    detail: Object.assign(detail, ...fields),
  };
}

function factEvents(call: CallInfo, f: Fact, level: number): Event[] {
  if (f.kind === 'job' && phaseLevel(f) <= level) {
    const detail = { kind: f.jobKind, phase: f.phase };
    return [{ op: 'job', level: phaseLevel(f), branch: f.branch, job: f.job, detail }];
  }
  if (f.kind === 'squash' && ADMIN <= level) {
    return [{ op: 'squash', level: ADMIN, branch: f.branch, job: call.job, detail: { removed: f.removed } }];
  }
  return [];
}

// A recompute's phases are `edits` but its failure; a squash's are `admin`, as its squash is, so that the squash names
// its requester.
function phaseLevel(f: JobFact): number {
  if (f.jobKind === 'recompute' && f.phase !== 'failed') {
    return EDITS;
  }
  if (f.jobKind === 'squash') {
    return ADMIN;
  }
  return CHANGES;
}
