// Links plugin on the keyword `x-link`, written as its kinds: `{ "$ref": "builtin:Link", "x-with":
// { "to": "<table>" } }` references a row of that table, at top level, in nested objects and in array items;
// `builtin:LinkPair` (`"to": [tables]`) a row of one of them, as `{ table, row }`. Clients write and read the row's
// id; the store holds its identity, so a rename of the row changes nothing here. It declares a value edge (`edge`); the
// base's references (features/refs) do the rest: encode and project, the value index, integrity, the remove check, the
// partial-commit check. Here: the kinds and backlinks. `builtin:TableRef` (`x-table`: a table's name) and
// `builtin:FieldRef` (`x-field`: a field's path in the table its row's top-level `of` field names) are declared the same
// way: a table and a field reference.
import {
  EngineError,
  type At,
  type Backlink,
  type BacklinkCount,
  type LinkFrom,
  type Page,
  type Paging,
  type Path,
} from '../../engine/foundation/types/types.ts';
import { LIMIT, pageOf, type Ctx, type Kind, type Plugin } from '../authoring.ts';

const known = async (ctx: Ctx, table: string) => {
  if (!(await ctx.tables()).some((t) => t.name === table))
    throw new EngineError('not_found', `no such table: ${table}`);
  return ctx.refs;
};

// A page of referrers (ordered by table, id, path), read one more than `limit`: its cursor is the last entry as JSON.
const paged = async (o: Paging, read: (after: Backlink | undefined, limit: number) => Promise<Backlink[]>) => {
  const limit = o.limit ?? LIMIT;
  return pageOf(await read(o.after ? JSON.parse(o.after) : undefined, limit + 1), limit, (b) => JSON.stringify(b));
};

// The plugin's methods on a handle of an engine created with it (create's type adds them).
export type LinksApi = {
  backlinks(at: At, table: string, id: string, opts?: Paging): Promise<Page<Backlink>>;
  backlinkCounts(at: At, table: string, id: string, opts?: { upTo?: number }): Promise<BacklinkCount[]>; // per field, up to upTo + 1
  linksFrom(at: At, table: string, id: string): Promise<LinkFrom[]>; // every reference a row holds
  references(at: At, table: string, opts?: Paging & { field?: Path }): Promise<Page<Backlink>>; // rows holding the table (x-table) or its field (x-field)
};

// What every reference kind takes besides its target: whether it may be null, its removal policy (`clear` needs
// nullable, `remove-item` an enclosing array item), a default (a value of the node).
const policy = (value: object) => ({
  nullable: { type: 'boolean', default: false },
  onRemove: { enum: ['restrict', 'clear', 'remove-item'], default: 'restrict' },
  default: { anyOf: [value, { type: 'null' }] },
});
const reference = (type: string, a: any, keyword: object) => ({
  type: a.nullable ? [type, 'null'] : type,
  ...('default' in a && { default: a.default }),
  ...keyword,
});
const NAME = { type: 'string', minLength: 1 };
const MEMBERS = {
  properties: { table: { type: 'string' }, row: { type: 'string' } },
  required: ['table', 'row'],
  additionalProperties: false,
};

const link: Kind = {
  version: 1,
  params: { required: ['to'], properties: { to: NAME, ...policy({ type: 'string' }) } },
  node: (a) => reference('string', a, { 'x-link': { to: a.to, onRemove: a.onRemove } }),
};
// A pair is a pair whatever the number of its tables.
const linkPair: Kind = {
  version: 1,
  params: {
    required: ['to'],
    properties: {
      to: { type: 'array', items: NAME, minItems: 1, uniqueItems: true },
      ...policy({ type: 'object', ...MEMBERS }),
    },
  },
  node: (a) => ({
    ...reference('object', a, { 'x-link': { to: a.to, onRemove: a.onRemove, pair: true } }),
    ...MEMBERS,
  }),
};

export const links: Plugin<LinksApi> = {
  keyword: 'x-link',
  edge: 'value',
  kinds: { 'builtin:Link': link, 'builtin:LinkPair': linkPair },
  api: ({ read }): LinksApi => ({
    backlinks: (at: At, table: string, id: string, o: Paging = {}) =>
      read(at, async (ctx) => {
        const refs = await known(ctx, table);
        return paged(o, (after, limit) => refs.referrers(table, id, after, limit));
      }),
    backlinkCounts: (at: At, table: string, id: string, o: { upTo?: number } = {}) =>
      read(at, async (ctx) => (await known(ctx, table)).counts(table, id, o.upTo)),
    linksFrom: (at: At, table: string, id: string) =>
      read(at, async (ctx) => (await known(ctx, table)).linksFrom(table, id)),
    references: (at: At, table: string, o: Paging & { field?: Path } = {}) =>
      read(at, async (ctx) => {
        const refs = await known(ctx, table);
        return paged(o, (after, limit) => refs.references(table, o.field, after, limit));
      }),
  }),
};

export const tableRefs: Plugin = {
  keyword: 'x-table',
  edge: 'table',
  kinds: {
    'builtin:TableRef': {
      version: 1,
      params: { properties: policy({ type: 'string' }) },
      node: (a) => reference('string', a, { 'x-table': { onRemove: a.onRemove } }),
    },
  },
};
export const fieldRefs: Plugin = {
  keyword: 'x-field',
  edge: 'field',
  kinds: {
    'builtin:FieldRef': {
      version: 1,
      params: { required: ['of'], properties: { of: NAME, ...policy({ type: 'string' }) } },
      node: (a) => reference('string', a, { 'x-field': { of: a.of, onRemove: a.onRemove } }),
    },
  },
};

export default links;
