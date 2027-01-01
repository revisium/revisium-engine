import type pg from 'pg';
import type { Scope } from '../../foundation/db/index.ts';
import { admitted, admittedExclusively, type Guarded, type InDraft } from '../../runtime/draft-states/index.ts';
import type { CtxOf } from '../../runtime/plugin-host/index.ts';
import { writeTransaction } from '../../versioning/call-context/index.ts';

export function drafts(db: pg.Pool, ctxOf: CtxOf) {
  const draftContext = async (c: pg.PoolClient, s: Scope, branch: string, op: Guarded) =>
    ctxOf(c, await admitted(c, s, branch, op));
  const inDraft: InDraft = (s, branch, op, fn) =>
    writeTransaction(db, async (c) => fn(await draftContext(c, s, branch, op)));
  const inDraftExclusively: InDraft = (s, branch, op, fn) =>
    writeTransaction(db, async (c) => fn(ctxOf(c, await admittedExclusively(c, s, branch, op))));
  return { draftContext, inDraft, inDraftExclusively };
}
