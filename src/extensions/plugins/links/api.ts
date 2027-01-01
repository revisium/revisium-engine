import {
  EngineError,
  type At,
  type Backlink,
  type BacklinkCount,
  type LinkFrom,
  type Page,
  type Paging,
  type Path,
} from '../../../engine/foundation/types/index.ts';
import { LIMIT, pageOf, type Ctx, type Plugin } from '../../contract.ts';

export type LinksApi = {
  backlinks(at: At, table: string, id: string, opts?: Paging): Promise<Page<Backlink>>;
  backlinkCounts(at: At, table: string, id: string, opts?: { upTo?: number }): Promise<BacklinkCount[]>;
  linksFrom(at: At, table: string, id: string): Promise<LinkFrom[]>;
  references(at: At, table: string, opts?: Paging & { field?: Path }): Promise<Page<Backlink>>;
};

type Base = Parameters<NonNullable<Plugin['api']>>[0];

type ReadPage = (after: Backlink | undefined, limit: number) => Promise<Backlink[]>;

export function linksApi({ read }: Base): LinksApi {
  return {
    backlinks: (at, table, id, o = {}) =>
      read(at, async (ctx) => {
        const refs = await refsOfKnown(ctx, table);
        return pageOfBacklinks(o, (after, limit) => refs.referrers(table, id, after, limit));
      }),
    backlinkCounts: (at, table, id, o = {}) =>
      read(at, async (ctx) => (await refsOfKnown(ctx, table)).counts(table, id, o.upTo)),
    linksFrom: (at, table, id) => read(at, async (ctx) => (await refsOfKnown(ctx, table)).linksFrom(table, id)),
    references: (at, table, o = {}) =>
      read(at, async (ctx) => {
        const refs = await refsOfKnown(ctx, table);
        return pageOfBacklinks(o, (after, limit) => refs.references(table, o.field, after, limit));
      }),
  };
}

async function refsOfKnown(ctx: Ctx, table: string): Promise<Ctx['refs']> {
  if (!(await ctx.tables()).some((t) => t.name === table)) {
    throw new EngineError('not_found', `no such table: ${table}`);
  }
  return ctx.refs;
}

async function pageOfBacklinks(o: Paging, readPage: ReadPage): Promise<Page<Backlink>> {
  const limit = o.limit ?? LIMIT;
  const after = o.after ? (JSON.parse(o.after) as Backlink) : undefined;
  return pageOf(await readPage(after, limit + 1), limit, (b) => JSON.stringify(b));
}
