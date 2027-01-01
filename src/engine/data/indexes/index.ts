export type { Spec } from './entries.ts';
export { SEARCH, specsOfTable } from './entries.ts';
export { searchExpressionOf } from './ddl.ts';
export { indexHooks } from './hooks.ts';
export { runIndexJob } from './job.ts';
export { indexesOf } from './listing.ts';
export { ensureIndex } from './ensure.ts';
export {
  buildingJobs,
  byUid,
  indexStates,
  orphanIndex,
  registerIndexes,
  tablesWithReadyIndex,
} from './store/registry.ts';
export { dropOrphanIndex, dropOrphanIndexes, dropOrphanIndexesInCall } from './drops.ts';
export { tablesWrittenInDraft } from './store/catalog.ts';
export { tables as indexTables } from './store/tables.ts';
