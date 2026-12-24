// The model: an in-memory reference of what the engine shows, small and obviously right, not fast. Whole snapshots copied
// on every write; identities (uids) issued by the model; a revision is immutable. A refusal throws before anything
// changes. Only the narrow core is modelled (projects, branches, Draft, Head, revisions, tables, rows, simple reads); an
// action or a schema outside it makes the model `blind` for the rest of the chain (literal expectations decide).
import { isDeepStrictEqual } from 'node:util';
import type { Point, Sel } from '../dsl/actions.ts';

export type MRow = { uid: number; id: string; data: unknown; token: string };
export type MTable = { uid: number; name: string; doc: object; rows: Map<number, MRow>; def?: true }; // def: `project:<name>`
export type Snap = Map<number, MTable>;
export type MRev = { n: number; parent: MRev | null; branch: string; snap: Snap; project: string };
// migrated: the Draft holds a migration (a second `migrate` is refused until commit or revert)
export type MBranch = {
  name: string;
  head: MRev;
  forkedFrom: MRev | null;
  draft: Snap;
  gen: number;
  migrated?: boolean;
};
export type MProject = { name: string; branches: Map<string, MBranch>; revs: MRev[] };
export type Labels = (label: string) => any;

export class Refusal extends Error {
  constructor(
    public code: string,
    public subjects?: Sel[],
  ) {
    super(code);
  }
}
export class Blind extends Error {}
export const refuse = (code: string, subjects?: Sel[]): never => {
  throw new Refusal(code, subjects);
};
export const canon = (v: unknown): string =>
  JSON.stringify(v, (_, x) =>
    x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort()) : x,
  );
export const same = (a: unknown, b: unknown) => isDeepStrictEqual(a, b);
export const copySnap = (s: Snap): Snap => new Map([...s].map(([u, t]) => [u, { ...t, rows: new Map(t.rows) }]));

export class Model {
  projects = new Map<string, MProject>();
  packages = new Map<string, Snap>();
  tags = new Set<string>(); // named cases this chain reached (random runs count them)
  requests = new Map<string, { what: string; out: unknown }>(); // `<project> <request id>` → the call it ran
  open?: string; // the last action met an open disagreement: the generator does not emit it
  cur!: MProject;
  private n = 0;
  next = () => ++this.n;
  tag = (name: string) => this.tags.add(name);

  project(name: string, root = 'main') {
    if (this.projects.has(name)) refuse('exists');
    const rev0: MRev = { n: this.next(), parent: null, branch: root, snap: new Map(), project: name };
    const first: MBranch = { name: root, head: rev0, forkedFrom: null, draft: new Map(), gen: this.next() };
    this.cur = { name, branches: new Map([[root, first]]), revs: [rev0] };
    this.projects.set(name, this.cur);
    return { name };
  }
  branch(name: string): MBranch {
    return this.cur.branches.get(name) ?? refuse('not_found');
  }
  // A revision of another project is not found here.
  revAt(label: string, L: Labels): MRev {
    const r: MRev = L(label).rev;
    return r.project === this.cur.name ? r : refuse('not_found');
  }
  snapAt(p: Point, L: Labels): Snap {
    if (p.pt === 'rev') return this.revAt(p.label, L).snap;
    return p.pt === 'draft' ? this.branch(p.b).draft : this.branch(p.b).head.snap;
  }
  // A Draft write: the Draft copied, `fn` changes the copy (or refuses: the Draft stays), the copy becomes the Draft.
  edit<T>(b: string, fn: (s: Snap, br: MBranch) => T): T {
    const br = this.branch(b);
    const s = copySnap(br.draft);
    const out = fn(s, br);
    br.draft = s;
    return out;
  }
  sameSnap(a: Snap, b: Snap): boolean {
    const rowsOf = (t: MTable) => [...t.rows.values()].map((r) => [r.uid, r.id, canon(r.data)]).sort();
    const shape = (s: Snap) => [...s.values()].map((t) => [t.uid, t.name, canon(t.doc), rowsOf(t)]).sort();
    return same(shape(a), shape(b));
  }

  fork(name: string, from: Point, L: Labels) {
    if (from.pt === 'draft') refuse('unsupported');
    const at: MRev = from.pt === 'rev' ? this.revAt(from.label, L) : this.branch(from.b).head;
    if (this.cur.branches.has(name)) refuse('exists'); // after the source resolves (engine order)
    if (at !== this.branch(at.branch).head) this.tag('fork from an older revision');
    const b = { name, head: at, forkedFrom: at, draft: copySnap(at.snap), gen: this.next() };
    this.cur.branches.set(name, b);
    return { name, head: at, forkedFrom: at };
  }
  commit(b: string) {
    const br = this.branch(b);
    if (this.sameSnap(br.draft, br.head.snap)) {
      if (br.draft !== br.head.snap) this.tag('net-empty Draft refused');
      refuse('no_changes');
    }
    const r: MRev = { n: this.next(), parent: br.head, branch: b, snap: copySnap(br.draft), project: this.cur.name };
    this.cur.revs.push(r);
    br.head = r;
    br.gen = this.next();
    br.migrated = false;
    return { rev: r, parent: r.parent };
  }
  revert(b: string) {
    const br = this.branch(b);
    if (!this.sameSnap(br.draft, br.head.snap)) this.tag('revert of changes');
    br.draft = copySnap(br.head.snap);
    br.gen = this.next();
    br.migrated = false;
    return { done: true };
  }

  // tables
  table(s: Snap, name: string): MTable {
    return [...s.values()].find((t) => t.name === name && !t.def) ?? refuse('not_found');
  }
  createTable(b: string, name: string, doc: object) {
    const text = JSON.stringify(doc).replace(LINK, '"x-link":"$1"'); // a plain link (`to` alone) is modelled
    if (/x-(?!order)|\$defs|\$id|"\$ref":"(?!project:)/.test(JSON.stringify(doc).replace(LINK, '')))
      throw new Blind('schema keyword');
    return this.edit(b, (s, br) => {
      if ([...s.values()].some((t) => t.name === name)) refuse('exists');
      const noTable = (to: string) => to !== name && ![...s.values()].some((t) => t.name === to && !t.def);
      for (const [, to] of text.matchAll(/"x-link":"([^"]*)"/g)) if (noTable(to)) refuse('dangling_ref');
      for (const [, ref] of text.matchAll(/"\$ref":"([^"]*)"/g))
        if (!s.has(this.defUid(s, ref))) refuse('dangling_ref');
      if ([...br.head.snap.values()].some((t) => t.name === name)) this.tag('table name reused');
      const uid = this.next();
      s.set(uid, { uid, name, doc, rows: new Map() });
      return {};
    });
  }
  defUid = (s: Snap, ref: string) => [...s.values()].find((t) => t.def && t.name === ref)?.uid ?? -1;
  // A document with every `project:` use replaced by the definition's document (for validation).
  resolved(s: Snap, doc: unknown): unknown {
    if (Array.isArray(doc)) return doc.map((x) => this.resolved(s, x));
    if (!doc || typeof doc !== 'object') return doc;
    const ref = (doc as { $ref?: string }).$ref;
    if (ref === 'builtin:Link') return { type: 'string', 'x-link': (doc as any)['x-with'].to };
    if (ref) return this.resolved(s, s.get(this.defUid(s, ref))!.doc);
    return Object.fromEntries(Object.entries(doc).map(([k, v]) => [k, this.resolved(s, v)]));
  }
  renameTable(b: string, name: string, to: string) {
    return this.edit(b, (s) => {
      const t = this.table(s, name);
      if ([...s.values()].some((x) => x.name === to)) refuse('exists');
      s.set(t.uid, { ...t, name: to });
      for (const x of s.values()) {
        const text = JSON.stringify(x.doc).replaceAll(linkTo(name), linkTo(to));
        if (text !== JSON.stringify(x.doc)) this.tag('linked table renamed');
        s.set(x.uid, { ...s.get(x.uid)!, doc: JSON.parse(text) });
      }
      return {};
    });
  }
  deleteTable(b: string, name: string) {
    return this.edit(b, (s) => {
      const t = this.table(s, name);
      const linked = [...s.values()].filter((x) => x !== t && JSON.stringify(x.doc).includes(linkTo(name)));
      if (linked.length) refuse('in_use');
      if (t.rows.size) this.tag('table with rows deleted');
      s.delete(t.uid);
      return {};
    });
  }

  // packages: a revision's tables and rows; an import into an empty project gets new identities
  exportTo(at: Point, pkg: string, L: Labels) {
    if (at.pt === 'draft') refuse('unsupported');
    this.packages.set(pkg, this.snapAt(at, L));
    return {};
  }
  corrupt(pkg: string, to: string, r: { table: string; id: string; data: unknown }) {
    const s = copySnap(this.packages.get(pkg)!);
    const t = this.table(s, r.table);
    const row = [...t.rows.values()].find((x) => x.id === r.id)!;
    t.rows.set(row.uid, { ...row, data: r.data });
    this.packages.set(to, s);
    return {};
  }
}

// Regression and feature tests (counted apart): kinds, to the end of the file. A plain link as
// written (`builtin:Link` with `to` alone), as text: the model reads the written form itself, not the engine's expansion.
export const LINK = /"\$ref":"builtin:Link","x-with":\{"to":"([^"]*)"\}/g;
export const linkTo = (table: string) => `"$ref":"builtin:Link","x-with":{"to":${JSON.stringify(table)}}`;
