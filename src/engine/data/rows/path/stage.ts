import { isDeepStrictEqual as same } from 'node:util';
import type { Put } from '../../../foundation/db/index.ts';
import { noted } from '../../../versioning/calls/index.ts';
import { putRows } from '../../../versioning/versions/index.ts';
import { removeAt } from '../../../runtime/generations/index.ts';
import type { Ctx, Event, Found, Plugin } from '../../../runtime/plugin-host/index.ts';
import { persist, verify } from './hooks.ts';
import { prepareRows } from './prepared.ts';
import { removedTogether } from './removed.ts';
import type { Part, WriteOpts, Writer } from './types.ts';

// The parts up to their persistence: every removal (one event per row), then every table's rows; a table whose rows all
// equal `was` is not staged. Returns the events to verify and the number of rows written.
export async function stage(writer: Writer, ctx: Ctx, parts: Part[], o: WriteOpts = {}) {
  const events: Event[] = [];
  let written = 0;
  for (const part of parts) {
    for (const e of await removeRows(writer.plugins, ctx, part, o.together)) {
      events.push(e);
    }
  }
  for (const part of parts) {
    const staged = await stageRows(writer, ctx, part, o);
    written += staged.written;
    if (staged.event) {
      events.push(staged.event);
    }
  }

  return { events, written };
}

// The parts staged, then verified (put, putMany, a plugin's ctx.write, a recompute, a batch). Returns the rows written.
export async function write(writer: Writer, ctx: Ctx, parts: Part[], o: WriteOpts = {}) {
  const { events, written } = await stage(writer, ctx, parts, o);
  await verify(writer.plugins, ctx, events);

  return written;
}

async function removeRows(plugins: Plugin[], ctx: Ctx, { name, gone = [] }: Part, together?: boolean) {
  const each = gone.map((r) => ({ kind: 'row' as const, table: name, id: r.id, to: null }));
  for (const [i, r] of gone.entries()) {
    await persist(plugins, ctx, each[i], () => removeAt(ctx.q, ctx.p, r.tbl, r.uid));
  }
  noteRemoved(ctx, gone);
  if (!together) {
    return each;
  }
  if (gone.length) {
    return [removedTogether(name, gone)];
  }

  return [];
}

function noteRemoved(ctx: Ctx, gone: Found[]) {
  const uids = gone.map((r) => r.uid);
  if (uids.length) {
    noted('rows', () => ({ branch: ctx.p.branch, table: gone[0].tbl, uids, n: uids.length, op: 'remove' }));
  }
}

async function stageRows(writer: Writer, ctx: Ctx, { name, t: known, rows, was: stored }: Part, o: WriteOpts) {
  if (!rows) {
    return { written: 0 };
  }
  const t = known ?? (await writer.tableOf(ctx.q, ctx.p, name));
  const { e, valid } = await prepareRows(writer.plugins, ctx, { name, t, rows }, o);
  const out = valid.filter(differsFrom(stored));
  const written = out.length;
  const event = { ...e, rows: o.all ? valid : out };
  const tableUnchanged = event.rows.length === 0 && stored !== undefined;
  if (tableUnchanged) {
    return { written };
  }
  await persist(writer.plugins, ctx, event, () => putRows(ctx.q, ctx.p, t.uid, out));

  return { event, written };
}

// A row equal to its stored form (data and note) is not written again.
function differsFrom(stored: Put[] | undefined) {
  const storedByUid = new Map(stored?.map((w) => [w.uid, w]));
  const unchanged = (r: Put) => {
    const was = storedByUid.get(r.uid!);
    return was !== undefined && same([r.data, r.note ?? null], [was.data, was.note ?? null]);
  };

  return (r: Put) => !unchanged(r);
}
