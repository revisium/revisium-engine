import { EngineError, type At, type Page, type Paging } from '../engine/foundation/types/types.ts';
import { LIMIT, pageOf, type Ctx, type Plugin } from '../plugins/authoring.ts';
import { LEVELS, type Level } from './levels.ts';
import type { AuditStorage } from './storage.ts';
import type { Blame, Editors } from './store/edits.ts';
import type { By } from './store/fragments.ts';
import type { Filter } from './store/log.ts';

export type AuditEvent = {
  id: string;
  recordedAt: string;
  by: By;
  op: string;
  level: Level;
  branch?: string;
  rev?: string;
  job?: string;
  request?: string;
  detail?: Record<string, unknown>;
};

// `from`, `until`: ISO times, [from, until); `table`: the schema events naming it.
export type LogFilter = Paging & Omit<Filter, 'level' | 'after'> & { level?: Level };

export type HistoryItem = Blame & { rev: string | null; kind: 'added' | 'changed' | 'removed'; updatedAt: string };

export type Digest = { day: string; branch: string; by: By; table: string; calls: number; rows: number };

// `from`, `until`: days (UTC), [from, until).
export type DigestFilter = Paging & Pick<Filter, 'actor' | 'branch' | 'from' | 'until'>;

export type AuditApi = {
  log(f?: LogFilter): Promise<Page<AuditEvent>>;
  blame(at: At, table: string, id: string): Promise<Blame | null>;
  history(at: At, table: string, id: string, opts?: Paging): Promise<Page<HistoryItem>>;
  editors(at: At): Promise<Editors>;
  digests(f?: DigestFilter): Promise<Page<Digest>>;
};

export type Base = Parameters<NonNullable<Plugin['api']>>[0];

const MAX_PAGE = 500;

type HistoryRequest = { table: string; id: string; after?: string; limit: number };

export function projectApi(base: Base, storage: AuditStorage): AuditApi {
  // oxlint-disable-next-line no-restricted-properties -- the plugin API's query, not SQL
  const { read: at, project, query } = base;
  return {
    log: (f = {}) => readLog(query, storage, project, f),
    blame: (point, table, id) => at(point, (ctx) => blameOf(ctx, storage, table, id)),
    history: (point, table, id, { after, limit = LIMIT } = {}) =>
      at(point, (ctx) => historyOf(ctx, storage, { table, id, after, limit })),
    editors: (point) => at(point, (ctx) => ctx.own(storage).editors()),
    digests: (f = {}) => readDigests(query, storage, project, f),
  };
}

export function readLog(query: Base['query'], storage: AuditStorage, project: number | string, o: LogFilter) {
  const { limit = LIMIT, ...f } = o;
  return query(async (own) => {
    const n = Math.min(limit, MAX_PAGE);
    const filter: Filter = { ...f, level: f.level === undefined ? undefined : LEVELS.indexOf(f.level) };
    const rows = await own(storage).log(project, filter, n);
    return pageOf<AuditEvent>(rows, n, (last) => last.id);
  });
}

async function uidAt(ctx: Ctx, table: string): Promise<string> {
  const found = (await ctx.tables()).find((t) => t.name === table);
  if (!found) {
    throw new EngineError('not_found', `no table ${table}`);
  }
  return found.uid;
}

async function blameOf(ctx: Ctx, storage: AuditStorage, table: string, id: string): Promise<Blame | null> {
  const tbl = await uidAt(ctx, table);
  const [row] = await ctx.own(storage).dated(tbl, [id]);
  return row ? (await ctx.own(storage).writers(tbl, [row]))[0] : null;
}

// The Draft's entry has no revision: its cursor is the revision it follows.
async function historyOf(ctx: Ctx, storage: AuditStorage, o: HistoryRequest) {
  const n = Math.min(o.limit, MAX_PAGE);
  const tbl = await uidAt(ctx, o.table);
  const versions = await ctx.own(storage).versions(tbl, o.id, o.after, n + 1);
  const shown = await ctx.own(storage).writers(tbl, versions);
  const items = versions.map(({ rev, kind, updatedAt }, i) => ({ rev, kind, updatedAt, ...shown[i] }));
  return pageOf<HistoryItem>(items, n, (last) => last.rev ?? String(ctx.p.rev));
}

// A page's cursor: how many digests it and the pages before it held.
function readDigests(query: Base['query'], storage: AuditStorage, project: string, o: DigestFilter) {
  const { after, limit = LIMIT, ...f } = o;
  return query(async (own) => {
    const page = { skip: Number(after ?? 0), limit: Math.min(limit, MAX_PAGE) };
    const rows = await own(storage).digests(project, f, page);
    return pageOf<Digest>(rows, page.limit, () => String(page.skip + page.limit));
  });
}
