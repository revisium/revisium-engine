import type { Event } from '../../../runtime/plugin-host/index.ts';

// The removals of table `name` as one event: a removal policy meets survivors only, each repaired against all of them
// (`checked`: by the caller).
export const removedTogether = (name: string, rows: { uid: string; id: string; data: unknown }[], checked = false) =>
  checkedBy(checked, { kind: 'row', table: name, id: rows[0].id, to: null, before: rows });

// One row's removal.
export const removedRow = (name: string, id: string, checked = false) =>
  checkedBy(checked, { kind: 'row', table: name, id, to: null });

type Removal = Extract<Event, { kind: 'row' }>;

function checkedBy(checked: boolean, e: Removal): Removal {
  if (checked) {
    return { ...e, checked: true };
  }

  return e;
}
