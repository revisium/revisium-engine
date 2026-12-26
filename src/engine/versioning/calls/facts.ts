// The audit contract: the base notes a fact where it makes the effect (store/requests.ts
// `noted`); the facts of a write transaction go to the recorder once, before that transaction commits. `table`: a table
// uid; `uids`: row uids (null: every row of the table this transaction stamped), `n` how many; `rev`, `draft`: revision
// numbers as text. No row data, no ids of rows, no schema documents.
import type { Call } from '../../foundation/types/types.ts';

export type Fact =
  | { kind: 'rows'; branch: number; table: string; uids: string[] | null; n: number; op?: 'rename' | 'remove' }
  | { kind: 'commit'; branch: number; rev: string; parent: string; partial?: { rows: number; fields: number } }
  | { kind: 'revert'; branch: number; draft: string; partial?: { rows: number; fields: number } }
  | { kind: 'merge'; branch: number; from: { branch: number; rev: string }; changes: number; resolved: number }
  | { kind: 'schema'; branch: number; tables: string[]; ops: number }
  | { kind: 'job'; job: string; branch: number; jobKind: string; phase: 'queued' | 'visible' | 'failed' | 'cancelled' }
  | { kind: 'squash'; branch: number; removed: string[] }
  // the project or branches a lifecycle call acts on (createProject, deleteProject, restoreProject, the purges)
  | { kind: 'scope'; project: number; branches?: number[] };
// The call a transaction belongs to (`op` its method, `args` its arguments); in a job's step: the job's kind as `op`, its
// id as `job`, no project (its facts name the branch).
export type CallInfo = Call & { project?: number; op: string; args: unknown[]; job?: string };
// An upkeep step of the recorder's storage queued in the transaction (a keyed job of kind `owner`).
export type Queue = (branch: number, step: string) => Promise<unknown>;
