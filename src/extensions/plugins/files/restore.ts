import type { Ctx, Event } from '../../contract.ts';
import { ownMembers, type File, type Info } from './file-versions.ts';
import type { Hold } from './store/holds.ts';
import { FILES } from './storage.ts';
import { filesOf, mapFiles } from './values.ts';

type RowsEvent = Extract<Event, { kind: 'rows' }>;

export async function restoreFilesOfRows(ctx: Ctx, e: RowsEvent, blank: Info): Promise<void> {
  const all = e.rows.flatMap((r) => filesOf(e.nodes, r.data));
  const holds = await ctx.own(FILES).held(
    all.map((f) => f.fileId),
    ctx.job?.id,
  );
  const shared = (f: File) => isHeldAlike(holds, f);
  await ctx.own(FILES).hold(
    all.filter(shared).map((f) => ({ key: f.fileId, info: ownMembers(blank, f) })),
    ctx.job?.id,
  );
  e.rows = e.rows.map((r) => ({
    ...r,
    data: mapFiles(e.nodes, r.data, (f) => (shared(f) ? f : { ...f, status: 'pending', url: '' })),
  }));
}

function isHeldAlike(holds: Hold[], f: File): boolean {
  return holds.some((h) => h.key === f.fileId && h.info?.hash === f.hash && h.info?.size === f.size);
}
