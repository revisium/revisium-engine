import { point, snapshot } from '../../foundation/db/index.ts';
import { draftVersion } from '../../versioning/calls/index.ts';
import { hasChanges } from '../../versioning/versions/index.ts';
import type { Handle } from './types.ts';

// The Draft's version (for `expectDraft`) and whether it differs from Head, in one snapshot.
export const draft = ({ engine, s }: Handle, branch: string) =>
  snapshot(engine.db, s, { branch, at: 'draft' }, async (q, p) => ({
    version: await draftVersion(q, p),
    changes: await hasChanges(q, await point(q, s, { branch, at: 'head' }), p),
  }));
