import { randomUUID } from 'node:crypto';
import type { Ctx, Event } from '../../contract.ts';
import { ownMembers, type File, type Info } from './file-versions.ts';
import { FILES } from './storage.ts';
import { tableOf } from './tables.ts';
import { filesOf, mapFiles } from './values.ts';

type RowsEvent = Extract<Event, { kind: 'rows' }>;

type Stored = { id: string; data: unknown };

// Known files by row id and fileId (`knownKey`).
type Known = Map<string, File>;

type Lost = { rowId: string; fileId: string };

export async function keepFilesOfRows(ctx: Ctx, e: RowsEvent, blank: Info): Promise<void> {
  const t = await tableOf(ctx, e.table);
  const versions = await ctx.store.everHeld(
    t.uid,
    e.rows.map((r) => r.id),
  );
  const known = storedFiles(e, versions);
  await knowHeldFiles(ctx, lostFiles(e, versions, known), known, blank);
  e.rows = e.rows.map((r) => ({ ...r, data: mapFiles(e.nodes, r.data, keptFile(known, r.id, blank)) }));
}

function storedFiles(e: RowsEvent, versions: Stored[]): Known {
  const stored = versions.flatMap((v) => filesOf(e.nodes, v.data).map((f) => [knownKey(v.id, f.fileId), f] as const));
  return new Map(stored.sort(([, a], [, b]) => uploadedLast(a) - uploadedLast(b)));
}

function uploadedLast(f: File): number {
  return Number(f.status === 'uploaded');
}

// A file a row's stored versions no longer show (a squash removed them): its receipt is the project's hold. A row with
// no stored version takes no file from another row.
function lostFiles(e: RowsEvent, versions: Stored[], known: Known): Lost[] {
  return e.rows
    .filter((r) => versions.some((v) => v.id === r.id))
    .flatMap((r) =>
      filesOf(e.nodes, r.data)
        .filter((f) => !known.has(knownKey(r.id, f.fileId)))
        .map((f) => ({ rowId: r.id, fileId: f.fileId })),
    );
}

async function knowHeldFiles(ctx: Ctx, lost: Lost[], known: Known, blank: Info): Promise<void> {
  if (!lost.length) {
    return;
  }
  const holds = await ctx.own(FILES).held(lost.map((l) => l.fileId));
  for (const h of holds.filter((x) => x.mine)) {
    for (const l of lost.filter((x) => x.fileId === h.key)) {
      known.set(knownKey(l.rowId, l.fileId), {
        fileId: h.key,
        status: 'uploaded',
        url: `/files/${h.key}`,
        ...ownMembers(blank, h.info ?? {}),
      });
    }
  }
}

function keptFile(known: Known, id: string, blank: Info) {
  return (f: File): File => {
    const stored = known.get(knownKey(id, f.fileId));
    if (stored) {
      return { ...f, ...stored };
    }
    return { ...blank, fileId: f.fileId || randomUUID(), status: 'pending', url: '' };
  };
}

function knownKey(rowId: string, fileId: string): string {
  return JSON.stringify([rowId, fileId]);
}
