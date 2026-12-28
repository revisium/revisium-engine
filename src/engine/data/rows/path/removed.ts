import type { Event } from '../../../runtime/plugin-host/index.ts';

// The removals of table `name` as one event: a removal policy meets survivors only, each repaired against all of them.
export const removedTogether = (name: string, rows: { uid: string; id: string; data: unknown }[]): Event => ({
  kind: 'row',
  table: name,
  id: rows[0].id,
  to: null,
  before: rows,
});
