import type pg from 'pg';
import { point, snapshot, type Scope } from '../../foundation/db/index.ts';
import { draftVersion } from '../../versioning/calls/index.ts';
import { hasChanges } from '../../versioning/versions/index.ts';

// The Draft's version (for `expectDraft`) and whether it differs from Head, in one snapshot.
export const draft = (db: pg.Pool, s: Scope, branch: string) =>
  snapshot(db, s, { branch, at: 'draft' }, async (q, p) => ({
    version: await draftVersion(q, p),
    changes: await hasChanges(q, await point(q, s, { branch, at: 'head' }), p),
  }));
