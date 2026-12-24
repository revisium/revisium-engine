// Row writes of the model: by uid; a rename keeps the uid, a removal ends it, a put of a new id issues one. A version
// token is the Draft generation that wrote the row plus what it wrote: an equal write keeps the token.
import { Ajv, type ValidateFunction } from 'ajv';
import { links } from './links.ts';
import {
  Blind,
  canon,
  refuse,
  same,
  type Labels,
  type MBranch,
  type MRow,
  type MTable,
  type Model,
  type Snap,
} from './state.ts';

const ajv = new Ajv({ strict: false });
const validators = new Map<string, ValidateFunction>();
type Opts = { expect?: string | null }; // null: create only
type Put = { id: string; data: unknown } & Opts;

export function valid(m: Model, s: Snap, t: MTable, id: string, data: unknown): void {
  const doc = m.resolved(s, t.doc) as object;
  const key = canon(doc);
  if (!validators.has(key)) validators.set(key, ajv.compile(doc));
  if (!validators.get(key)!(data)) refuse('invalid_data', [{ table: t.name, id }]);
}
const rowOf = (t: MTable, id: string) => [...t.rows.values()].find((r) => r.id === id);
const existing = (t: MTable, id: string) => rowOf(t, id) ?? refuse('not_found', [{ table: t.name, id }]);
const free = (t: MTable, id: string) => rowOf(t, id) && refuse('exists', [{ table: t.name, id }]);

export function write(m: Model, br: MBranch, t: MTable, r: MRow | undefined, id: string, data: unknown, uid = 0): MRow {
  if (r && r.id === id && same(r.data, data)) {
    m.tag('equal write');
    return r;
  }
  uid = r?.uid ?? (uid || m.next());
  const atHead = br.head.snap.get(t.uid);
  if (!r && atHead && rowOf(atHead, id)) m.tag('removed id put again');
  const old = atHead?.rows.get(uid);
  if (r && old?.id === id && same(old.data, data)) m.tag('row edited back to Head');
  const row = { uid, id, data, token: `${br.gen}|${uid}|${id}|${canon(data)}` };
  t.rows.set(uid, row);
  return row;
}

// RFC 6902 add, replace, remove, move (pointers into the row as read; own members only; array indexes without leading
// zeros, `-` = the end for add); a pointer that does not apply: invalid_data; copy and test: unsupported.
type PatchOp = { op: string; path: string; from?: string; value?: unknown };
function patched(data: unknown, ops: PatchOp[], t: MTable, id: string) {
  const out = structuredClone(data) as any;
  const bad = (): never => refuse('invalid_data', [{ table: t.name, id }]);
  const index = (k: string, max: number) => (/^(0|[1-9]\d*)$/.test(k) && +k <= max ? +k : bad());
  const own = (at: any, k: string) => at !== null && typeof at === 'object' && Object.hasOwn(at, k);
  const parent = (path: string): [any, string] => {
    if (!path.startsWith('/') || /~[^01]|~$/.test(path)) bad();
    const keys = path
      .split('/')
      .slice(1)
      .map((k) => k.replace(/~1/g, '/').replace(/~0/g, '~'));
    if (keys.includes('__proto__')) bad();
    const last = keys.pop()!;
    const at = keys.reduce((x, k) => (Array.isArray(x) ? x[index(k, x.length - 1)] : own(x, k) ? x[k] : bad()), out);
    return at !== null && typeof at === 'object' ? [at, last] : bad();
  };
  const take = ([at, k]: [any, string]) => {
    if (Array.isArray(at)) return at.splice(index(k, at.length - 1), 1)[0];
    const v = own(at, k) ? at[k] : bad();
    delete at[k];
    return v;
  };
  const place = ([at, k]: [any, string], v: unknown, add: boolean) => {
    if (Array.isArray(at))
      at.splice(add && k === '-' ? at.length : index(k, at.length - (add ? 0 : 1)), add ? 0 : 1, v);
    else if (add || own(at, k)) at[k] = v;
    else bad();
  };
  for (const o of ops) {
    if (!['add', 'remove', 'replace', 'move'].includes(o.op)) refuse('unsupported');
    if (o.path === '' || (o.op !== 'remove' && o.op !== 'move' && !('value' in o))) bad();
    if (o.op === 'move' && o.path.startsWith(o.from + '/')) bad(); // into its own child
    if (o.op === 'move') place(parent(o.path), take(parent(o.from!)), true);
    else if (o.op === 'remove') take(parent(o.path));
    else place(parent(o.path), structuredClone(o.value), o.op === 'add');
  }
  return out;
}

// A row's version as read: its token and the ids its links show (a renamed target changes it).
export const readToken = (m: Model, s: Snap, t: MTable, r: MRow) =>
  `${r.token}|${canon(links(m).project(s, t, r.data))}`;

export function rowWrites(m: Model, L: Labels) {
  const lk = links(m);
  const tokenOf = (s: Snap, t: MTable, r: MRow | undefined) => r && readToken(m, s, t, r);
  const expected = (s: Snap, t: MTable, r: MRow | undefined, id: string, o: Opts) => {
    if (o.expect === null) return refuseTaken(t, r, id);
    if (o.expect === undefined || tokenOf(s, t, r) === L(o.expect).version) return;
    if (r) m.tag('stale expect refused');
    refuse('conflict', [{ table: t.name, id }]);
  };
  const putRows = (s: Snap, br: MBranch, name: string, puts: Put[]) => {
    const t = m.table(s, name);
    for (const p of puts) expected(s, t, rowOf(t, p.id), p.id, p);
    if (new Set(puts.map((p) => p.id)).size < puts.length) refuse('exists', [{ table: name }]);
    // every row of the call placed first: a link may name a row the call writes, itself too (links before validity)
    const slots = puts.map((p) => {
      const r = rowOf(t, p.id);
      const uid = r?.uid ?? m.next();
      if (!r) t.rows.set(uid, { uid, id: p.id, data: null, token: '' });
      const was = [...(br.head.snap.get(t.uid)?.rows.values() ?? [])].find((h) => h.id === p.id);
      const now = was && t.rows.get(was.uid);
      if (!r && now) m.tag(lk.backlinks(s, name, now.id).length ? 'old id of a linked row reused' : 'old id reused');
      return [r, uid] as const;
    });
    const stored = puts.map((p) => lk.encode(s, t, p.data));
    for (const p of puts) valid(m, s, t, p.id, p.data);
    const written = puts.map((p, i) => write(m, br, t, slots[i][0], p.id, stored[i], slots[i][1]));
    return written.map((r) => ({ id: r.id, version: readToken(m, s, t, r) }));
  };
  const patchRow = (s: Snap, br: MBranch, name: string, id: string, ops: any[], o: Opts) => {
    const t = m.table(s, name);
    expected(s, t, rowOf(t, id), id, o);
    const r = existing(t, id);
    const data = patched(lk.project(s, t, r.data), ops, t, id);
    const stored = lk.encode(s, t, data);
    valid(m, s, t, id, data);
    return readToken(m, s, t, write(m, br, t, r, id, stored));
  };
  const removeRow = (s: Snap, t: MTable, id: string, o: Opts = {}) => {
    expected(s, t, rowOf(t, id), id, o);
    const r = existing(t, id);
    t.rows.delete(r.uid);
  };
  return {
    put: (b: string, name: string, id: string, data: unknown, o: Opts = {}) =>
      m.edit(b, (s, br) => ({ version: putRows(s, br, name, [{ id, data, ...o }])[0].version })),
    putMany: (b: string, name: string, puts: Put[]) =>
      m.edit(b, (s, br) => {
        if (puts.length > 2000) refuse('too_large'); // as a batch
        return { items: putRows(s, br, name, puts) };
      }),
    patch: (b: string, name: string, id: string, ops: any[], o: Opts = {}) =>
      m.edit(b, (s, br) => ({ version: patchRow(s, br, name, id, ops, o) })),
    patchMany: (b: string, name: string, ids: string[], ops: any[]) =>
      m.edit(b, (s, br) => {
        if (!Array.isArray(ids)) throw new Blind('a filter');
        ids.forEach((id) => existing(m.table(s, name), id));
        ids.forEach((id) => patchRow(s, br, name, id, ops, {}));
        return { done: true };
      }),
    rename: (b: string, name: string, id: string, to: string, o: Opts = {}) =>
      m.edit(b, (s, br) => {
        const t = m.table(s, name);
        expected(s, t, rowOf(t, id), id, o);
        const r = existing(t, id);
        free(t, to);
        const before = br.head.snap.get(t.uid)?.rows.get(r.uid);
        if (before) m.tag(before.id === to ? 'row renamed back' : 'committed row renamed');
        if (lk.backlinks(s, name, id).length) m.tag('link target renamed');
        return { version: readToken(m, s, t, write(m, br, t, r, to, r.data)) };
      }),
    remove: (b: string, name: string, id: string, o: Opts = {}) =>
      m.edit(b, (s) => (removeRow(s, m.table(s, name), id, o), lk.removable(s), {})),
    removeMany: (b: string, name: string, ids: string[]) =>
      m.edit(b, (s) => {
        const t = m.table(s, name);
        if (!Array.isArray(ids)) throw new Blind('a filter');
        ids.forEach((id) => existing(t, id));
        ids.forEach((id) => removeRow(s, t, id));
        lk.removable(s);
        return { done: true };
      }),
    copy: (b: string, name: string, id: string, to: string, o: Opts = {}) =>
      m.edit(b, (s, br) => {
        const t = m.table(s, name);
        expected(s, t, rowOf(t, id), id, o);
        const r = existing(t, id);
        free(t, to);
        return { version: readToken(m, s, t, write(m, br, t, undefined, to, r.data)) };
      }),
    batch: (b: string, changes: { table: string; put?: Put[]; remove?: ({ id: string } & Opts)[] }[]) =>
      m.edit(b, (s, br) => {
        const keys = changes.flatMap((c) => [...(c.put ?? []), ...(c.remove ?? [])].map((r) => `${c.table}/${r.id}`));
        if (keys.length > 2000) refuse('too_large'); // before the versions: a call too large to read
        for (const c of changes) {
          const t = m.table(s, c.table);
          for (const r of [...(c.put ?? []), ...(c.remove ?? [])]) expected(s, t, rowOf(t, r.id), r.id, r);
        }
        if (new Set(keys).size < keys.length) refuse('exists');
        for (const c of changes) c.remove?.forEach((r) => existing(m.table(s, c.table), r.id));
        for (const c of changes)
          // every row of the batch placed first: a link may name a row of a later table
          for (const p of c.put ?? []) {
            const t = m.table(s, c.table);
            const uid = rowOf(t, p.id) ? 0 : m.next();
            if (uid) t.rows.set(uid, { uid, id: p.id, data: null, token: '' });
          }
        const items = changes.flatMap((c) =>
          putRows(s, br, c.table, (c.put ?? []).map(withoutExpect)).map((r) => ({ table: c.table, ...r })),
        );
        changes.forEach((c) => c.remove?.forEach((r) => removeRow(s, m.table(s, c.table), r.id, r)));
        lk.removable(s);
        return { items };
      }),
    // A package into the Draft of main of an empty project: every table and row with a new identity, rows checked.
    importFrom: (_b: string, pkg: string) =>
      m.edit('main', (s, br) => {
        if (s.size || br.head.snap.size) refuse('invalid_state');
        if ([...m.packages.get(pkg)!.values()].some((t) => JSON.stringify(t.doc).includes('builtin:Link')))
          throw new Blind('links');
        for (const t of m.packages.get(pkg)!.values()) {
          const uid = m.next();
          const copy: MTable = { uid, name: t.name, doc: t.doc, rows: new Map() };
          for (const r of t.rows.values()) valid(m, s, copy, r.id, r.data);
          s.set(uid, copy);
          for (const r of [...t.rows.values()].sort((x, y) => (x.id < y.id ? -1 : 1)))
            write(m, br, copy, undefined, r.id, r.data);
        }
        return { done: true };
      }),
  };
}

// Regression and feature tests (counted apart): create-only writes, to the end of the file.
// A create-only write (`expect: null`) of a row that exists.
function refuseTaken(t: MTable, r: MRow | undefined, id: string) {
  if (r) refuse('exists', [{ table: t.name, id }]);
}
// A batch's put once every expect of the batch is checked: its rows are placed before they are written.
function withoutExpect({ expect: _, ...put }: Put) {
  return put;
}
