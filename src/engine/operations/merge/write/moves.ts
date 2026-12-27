import type { Event } from '../../../runtime/plugin-host/index.ts';
import { CATALOG, moveRow } from '../../../versioning/versions/index.ts';
import type { Write } from '../plan/planning.ts';
import { persistStep, type Writing } from './writing.ts';

type Naming = (tbl: string) => string;

const renamed = (w: Write) => w.ours && w.to && w.ours.id !== w.to.id;

const removal = (w: Write) => w.ours && !w.to;

// Removals first, then renames; a rename onto an id another rename frees waits under its uid.
export async function moveRows(m: Writing, ws: Write[], name: Naming): Promise<void> {
  for (const w of ws.filter(removal)) {
    await moveOne(m, w, name(w.tbl));
  }

  const frees = (w: Write) => ws.some((x) => renamed(x) && x.tbl === w.tbl && x.ours!.id === w.to!.id);
  const waiting = ws.filter((w) => renamed(w) && frees(w));
  for (const w of waiting) {
    await moveOne(m, w, name(w.tbl), w.uid);
  }

  for (const w of ws.filter((x) => renamed(x) && !frees(x))) {
    await moveOne(m, w, name(w.tbl));
  }

  for (const w of waiting) {
    await moveRow(m.ctx.q, m.ctx.p, { tbl: w.tbl, id: w.uid }, w.to!.id);
  }
}

// `via`: the id the row holds until every move of its kind is done (its own uid: a swap or a chain of renames).
function moveOne(m: Writing, w: Write, table: string, via = w.to?.id ?? null): Promise<void> {
  return persistStep(m, moveEvent(w, table), () => moveRow(m.ctx.q, m.ctx.p, { tbl: w.tbl, id: w.ours!.id }, via));
}

function moveEvent(w: Write, table: string): Event {
  const to = w.to?.id ?? null;
  if (w.tbl === CATALOG) {
    return { kind: 'table', table: w.ours!.id, to };
  }

  return { kind: 'row', table, id: w.ours!.id, to };
}
