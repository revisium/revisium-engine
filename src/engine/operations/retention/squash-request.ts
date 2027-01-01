// A squash on demand: the policy in force, a one-off one, or (`before` alone) everything older than `before` not
// protected. Dry: every revision with the reasons it stays (none: a squash with these arguments removes it).
import {
  EngineError,
  type Operation,
  type Retained,
  type Retention,
  type SquashOptions,
  type SquashResult,
} from '../../foundation/types/index.ts';
import { point, type Point, type Q, type Scope } from '../../foundation/db/index.ts';
import { enqueue } from '../../runtime/jobs/index.ts';
import { writeTransaction } from '../../versioning/call-context/index.ts';
import { read, type Handle } from './locking.ts';
import { valid } from './policy.ts';
import { keep } from './store/keep.ts';
import { inForce } from './store/policy.ts';

// A squash's branch, policy and floor (a revision number).
type Squashing = { branch: number; policy: Retention; before: string | null };

export async function squashBranch(
  h: Handle,
  branch: string,
  o: SquashOptions,
): Promise<Operation<Retained[] | SquashResult>> {
  if (o.dry) {
    return { done: true, result: await read(h, async (q) => retained(q, await squashing(q, h.s, branch, o))) };
  }

  const id = await writeTransaction(h.db, async (q) => {
    const x = await squashing(q, h.s, branch, o);
    return enqueue(q, x.branch, { kind: 'squash', args: runArgs(x, o) });
  });
  return h.work.operation(h.s, id, o);
}

async function squashing(q: Q, s: Scope, branch: string, o: SquashOptions): Promise<Squashing> {
  const b = await point(q, s, { branch, at: 'head' });
  const before = o.before === undefined ? null : await point(q, s, { rev: o.before });
  const onAnotherBranch = before && before.branch !== b.branch;
  if (onAnotherBranch) {
    throw new EngineError('not_found', `no revision ${o.before} on ${branch}`);
  }

  const policy = await policyFor(q, b.branch, o, before);
  if (!policy) {
    throw new EngineError('invalid_state', `${branch}: no retention policy in force and none given`);
  }

  return { branch: b.branch, policy, before: before?.rev ?? null };
}

// A one-off policy, else the one in force unless only a floor is given.
async function policyFor(q: Q, branch: number, o: SquashOptions, before: Point | null) {
  if (o.policy) {
    return valid(o.policy);
  }

  if (before) {
    return {};
  }

  return (await inForce(q, branch))?.policy;
}

// A run not by the policy in force carries its own.
function runArgs(x: Squashing, o: SquashOptions) {
  if (o.policy || x.before) {
    return { policy: x.policy, before: x.before };
  }

  return { before: x.before };
}

// A dry squash: every revision of the squashed branch with the reasons it stays (none: it would go).
const retained = async (q: Q, x: Squashing): Promise<Retained[]> =>
  (await keep(q, x.branch, x.policy, x.before)).map(({ at, ...r }) => ({ ...r, committedAt: at.toISOString() }));
