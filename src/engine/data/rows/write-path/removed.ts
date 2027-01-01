import type { Event } from '../../../runtime/plugin-host/index.ts';
import { decide } from '../../refs/index.ts';

// The removals of table `name` as one event: a removal policy meets survivors only, each repaired against all of them
// (`decided`: by the caller).
export const removedTogether = (name: string, rows: { uid: string; id: string; data: unknown }[], decided = false) =>
  decidedBy(decided, { kind: 'row', table: name, id: rows[0].id, to: null, before: rows });

// One row's removal.
export const removedRow = (name: string, id: string, decided = false) =>
  decidedBy(decided, { kind: 'row', table: name, id, to: null });

type Removal = Extract<Event, { kind: 'row' }>;

function decidedBy(decided: boolean, e: Removal): Removal {
  if (decided) {
    return decide(e);
  }

  return e;
}
