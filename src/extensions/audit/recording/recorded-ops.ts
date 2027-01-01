import { ADMIN, CHANGES, type Level } from '../levels.ts';

// The named arguments an op's event keeps (null: not recorded).
export type Detail = (a: any[], now: { was: Level; records?: number }) => object | null;

const branch: Detail = (a) => ({ branch: a[0] });

const table: Detail = (a) => ({ branch: a[0], table: a[1] });

const named: Detail = (a) => ({ name: a[0] });

const definition: Detail = (a) => ({ branch: a[0], name: typeof a[1] === 'string' ? a[1] : a[1]?.name });

// The recorded ops: the level from which each is recorded and its detail.
export const OPS: Record<string, [number, Detail]> = {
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
