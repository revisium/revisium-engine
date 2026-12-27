import type { Rule } from './rules.ts';

const GUARDS = {
  put: [],
  putMany: [],
  rename: [],
  remove: [],
  createTable: [],
  plugin: [],
  patch: [],
  copy: [],
  batch: [],
  patchMany: ['migrating'],
  removeMany: ['migrating'],
  setSchema: ['bulking'],
  patchSchema: ['bulking'],
  'setSchema(dry)': [],
  'patchSchema(dry)': [],
  migrate: ['migration', 'bulking'],
  'migrate(dry)': ['migration'],
  renameTable: ['job'],
  deleteTable: ['job'],
  createDefinition: ['job'],
  deleteDefinition: ['job'],
  commit: ['job', 'stale'],
  publishChangeSet: ['job', 'stale'],
  revert: ['job'],
  'revert(select)': ['job'],
  dropChangeSet: ['job'],
  merge: ['job'],
  createChangeSet: [],
  addToChangeSet: [],
  removeFromChangeSet: [],
  import: ['job', 'migration', 'stale'],
  deleteBranch: ['job'],
  restoreBranch: ['job'],
} satisfies Record<string, Rule[]>;

export type Guarded = keyof typeof GUARDS;

export const rulesOf = (op: Guarded) => GUARDS[op] as Rule[];
