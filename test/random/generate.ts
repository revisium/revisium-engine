// Random chains from the modelled vocabulary. Arguments are drawn from the model's state as the chain grows: mostly
// valid targets, some near misses (a missing id, a taken name, a stale version), some data that breaks the schema.
// Deterministic: mulberry32 seeded by (seed, chain); no clock. Returns the chain and the named cases it reaches.
import * as A from '../dsl/actions.ts';
import { arr, link, obj, str } from '../dsl/schema.ts';
import { modelStep } from '../model/reads.ts';
import { Blind, Model, type MBranch, type MTable } from '../model/state.ts';

type Doc = { type: string; properties?: Record<string, Doc>; items?: Doc; 'x-with'?: { to: string } };
export class Rng {
  constructor(private s: number) {}
  next() {
    this.s = (this.s + 0x6d2b79f5) | 0;
    let t = Math.imul(this.s ^ (this.s >>> 15), 1 | this.s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  int = (n: number) => Math.floor(this.next() * n);
  chance = (p: number) => this.next() < p;
  pick = <T>(xs: T[]): T => xs[this.int(xs.length)];
  weighted = (ws: [string, number][]) => {
    let x = this.next() * ws.reduce((n, [, w]) => n + w, 0);
    return ws.find(([, w]) => (x -= w) < 0)![0];
  };
}

const SCALARS = ['string', 'number', 'integer', 'boolean'];
const ON_ROWS = new Set(['patch', 'patchMany', 'rename', 'remove', 'removeMany', 'copy']);
const IDS = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6'];
const WEIGHTS: [string, number][] = [
  ['put', 20],
  ['putMany', 4],
  ['patch', 8],
  ['patchMany', 2],
  ['rename', 9],
  ['remove', 5],
  ['removeMany', 2],
  ['copy', 4],
  ['batch', 4],
  ['table', 4],
  ['renameTable', 2],
  ['deleteTable', 1],
  ['addField', 3],
  ['removeField', 2],
  ['rewrite', 2],
  ['commit', 9],
  ['revert', 3],
  ['partial', 6],
  ['fork', 3],
  ['read', 10],
];

function doc(r: Rng, depth = 0): Doc {
  const kind =
    depth < 2
      ? r.weighted([
          ['scalar', 7],
          ['object', 2],
          ['array', 2],
        ])
      : 'scalar';
  if (kind === 'object') return obj(fields(r, depth + 1)) as Doc;
  if (kind === 'array') return { type: 'array', items: r.chance(0.5) ? { type: r.pick(SCALARS) } : doc(r, depth + 1) };
  return { type: r.pick(SCALARS) };
}
const fields = (r: Rng, depth: number) =>
  Object.fromEntries(Array.from({ length: 1 + r.int(3) }, (_, i) => [`f${i}`, doc(r, depth)]));
let linkable: (table: string) => string[] = () => []; // ids a link may name (the branch being written)
function value(r: Rng, d: Doc): unknown {
  const to = d['x-with']?.to; // a link
  if (to) return ((ids) => (ids.length && r.chance(0.85) ? r.pick(ids) : r.pick(IDS)))(linkable(to));
  if (d.type === 'object') return Object.fromEntries(Object.entries(d.properties!).map(([k, s]) => [k, value(r, s)]));
  if (d.type === 'array') return Array.from({ length: r.int(3) }, () => value(r, d.items!));
  return r.pick(
    ({ string: ['a', 'b', ''], number: [0, 1, 2.5], integer: [0, 7], boolean: [true, false] } as any)[d.type],
  );
}
// A value of the wrong type somewhere, a member missing or one too many.
function broken(r: Rng, d: Doc): unknown {
  const v = value(r, d) as Record<string, unknown>;
  const k = r.pick(Object.keys(v));
  const how = r.int(3);
  if (how === 0) delete v[k];
  else if (how === 1) v.zz = 1;
  else v[k] = typeof v[k] === 'string' ? 5 : 'x';
  return v;
}
// Pointers to the leaves of objects (arrays: their end, to append).
const leaves = (d: Doc, at = ''): [string, Doc][] =>
  d.type === 'object'
    ? Object.entries(d.properties!).flatMap(([k, s]) => leaves(s, `${at}/${k}`))
    : [[d.type === 'array' ? `${at}/-` : at, d.type === 'array' ? d.items! : d]];

export function generate(seed: number, chain: number, maxLength = 60) {
  const r = new Rng((seed * 1_000_003) ^ (chain * 7919));
  let m = new Model();
  let labels = new Map<string, any>();
  const L = (l: string) => labels.get(l);
  const run = (x: A.Act) => {
    m.open = undefined;
    try {
      const v = modelStep(m, x, L);
      const label = A.optsOf(x).label;
      if (label && !m.open) labels.set(label, v);
    } catch (e) {
      if (e instanceof Blind) m.open = 'blind'; // not modelled (a partial commit in a migration): left out
    }
  };
  // The model of the chain as emitted (an action left out may already have changed it).
  const replay = (acts: A.Act[]) => {
    const tags = m.tags;
    [m, labels] = [new Model(), new Map()];
    [A.project('p'), ...acts].forEach(run);
    m.tags = tags;
  };
  run(A.project('p'));
  const out: A.Act[] = [];
  let length = 1;
  while (length < maxLength && r.chance(0.95)) length++;
  const branch = (): MBranch | undefined =>
    r.chance(0.03) ? undefined : r.chance(0.7) ? m.branch('main') : r.pick([...m.cur.branches.values()]);
  const point = (b?: MBranch, drafts = 0.5): A.Point => {
    const commits = [...labels.keys()].filter((l) => l.startsWith('v'));
    if (commits.length && r.chance(0.2)) return A.rev(r.pick(commits));
    return r.chance(drafts) ? A.draft(b?.name ?? 'nb') : A.head(b?.name ?? 'nb');
  };
  for (let i = 0; out.length < length; i++) {
    const b = branch();
    const tables: MTable[] = b ? [...b.draft.values()].filter((x) => !x.def) : [];
    linkable = (to) => [...(tables.find((x) => x.name === to)?.rows.values() ?? [])].map((x) => x.id);
    const t: MTable | undefined = tables.length && r.chance(0.92) ? r.pick(tables) : undefined;
    const name = t?.name ?? r.pick(['t1', 't2', 't3']);
    const d = (t?.doc ?? obj({ f0: str })) as Doc;
    const ids = t ? [...t.rows.values()].map((x) => x.id) : [];
    const id = (existing = 0.75) => (ids.length && r.chance(existing) ? r.pick(ids) : r.pick(IDS));
    const data = () => (r.chance(0.88) ? value(r, d) : broken(r, d));
    const writes = [...labels.keys()].filter((l) => l.startsWith('w'));
    const o = (label = r.chance(0.3)) => {
      const x = {
        label: label ? `w${i}` : undefined,
        expect: writes.length && r.chance(0.12) ? r.pick(writes) : undefined,
      };
      return x.label || x.expect ? JSON.parse(JSON.stringify(x)) : undefined;
    };
    const leaf = r.pick(leaves(d));
    const op = () =>
      r.chance(0.9)
        ? { op: leaf[0].endsWith('-') ? 'add' : 'replace', path: leaf[0] || '/zz', value: value(r, leaf[1]) }
        : { op: r.pick(['replace', 'remove']), path: r.pick(['/zz', leaf[0] || '/zz']) };
    const row = () => ({ id: id(0.5), data: data(), ...o(false) });
    let kind = !tables.length && r.chance(0.6) ? 'table' : r.weighted(WEIGHTS);
    if (!ids.length && ON_ROWS.has(kind) && r.chance(0.8)) kind = 'put'; // an empty table: rows first
    const x: A.Act = (
      {
        put: () => A.put(name, id(0.5), data(), o()),
        putMany: () => A.putMany(name, Array.from({ length: 1 + r.int(3) }, row)),
        patch: () => A.patch(name, id(), [op()], o()),
        patchMany: () =>
          A.patchMany(
            name,
            [id(), id()].filter((v, k, a) => a.indexOf(v) === k),
            [op()],
          ),
        rename: () => A.rename(name, id(), id(0.2), o(false)),
        remove: () => A.remove(name, id(), o(false)),
        removeMany: () => A.removeMany(name, [id()]),
        copy: () => A.copy(name, id(), id(0.2)),
        batch: () => A.batch([{ table: name, put: [row()].slice(r.int(2)), remove: ids.length ? [{ id: id() }] : [] }]),
        table: () => {
          const name = r.pick(['t1', 't2', 't3', 't4']);
          const to = tables.length && r.chance(0.85) ? r.pick(tables).name : name;
          const lk = r.chance(0.7) ? link(to) : arr(link(to));
          return A.table(name, obj({ ...fields(r, 0), ...(r.chance(0.4) && { lk }) }));
        },
        renameTable: () => A.renameTable(name, r.pick(['t1', 't2', 't3', 't4'])),
        deleteTable: () => A.deleteTable(name),
        addField: () => {
          const f: Doc = { type: r.pick(SCALARS) };
          const k = r.chance(0.1) ? r.pick(Object.keys(d.properties!)) : `g${i}`;
          const bad = r.chance(0.1) ? { default: f.type === 'string' ? 5 : 'x' } : {};
          return A.migrate([{ op: 'add', table: name, path: [k], schema: f, default: value(r, f), ...bad }]);
        },
        removeField: () => {
          const keys = Object.keys(d.properties!);
          const k = keys.length > 1 && r.chance(0.9) ? r.pick(keys) : 'zz';
          return A.migrate([{ op: 'remove', table: name, path: [k] }], r.chance(0.4) ? { allowLoss: true } : undefined);
        },
        rewrite: () => rewrite(r, name, d, i),
        commit: () => A.commit({ label: `v${i}` }),
        revert: () => A.revert(),
        partial: () => {
          const other = tables.length ? r.pick(tables) : undefined;
          const select = [r.chance(0.25) ? { table: name } : { table: name, id: id(0.85) }];
          if (other && r.chance(0.3))
            select.push(r.chance(0.5) ? { table: other.name } : { table: other.name, id: 'r1' });
          return r.chance(0.6) ? A.commit({ select, label: `v${i}` }) : A.revert({ select });
        },
        fork: () => A.fork(r.pick(['b1', 'b2', 'b3']), point(b, 0.1)),
        read: () =>
          r.pick([
            () => A.see(point(b), name, id()),
            () => A.rows(point(b), name),
            () => A.tables(point(b)),
            () => A.diff(point(b), point(branch())),
            () => A.backlinks(point(b), name, id()),
            () => A.counts(point(b), name, id()),
            () => A.linksFrom(point(b), name, id()),
            () => A.draftInfo(b?.name ?? 'nb'),
            () => A.revisions(b?.name ?? 'nb'),
            () => A.branches(),
          ])(),
      } as Record<string, () => A.Act>
    )[kind]();
    const step = kind === 'fork' || kind === 'read' || b?.name === 'main' ? x : { ...x, b: b?.name ?? 'nb' };
    run(step);
    if (m.open) replay(out); // an open disagreement: the action is left out
    else out.push(step);
  }
  return { acts: out, tags: m.tags };
}

// Regression and feature tests (counted apart): document saves, to the end of the file.
// A table's document written anew, without ids: as stored, with a field added, one removed, or one of another kind.
function rewrite(r: Rng, name: string, d: Doc, i: number) {
  const fields: Record<string, object> = { ...d.properties };
  const keys = Object.keys(fields);
  const how = r.int(4);
  if (how === 1) fields[`g${i}`] = { type: r.pick(SCALARS) };
  if (how === 2 && keys.length > 1) delete fields[r.pick(keys)];
  if (how === 3) fields[r.pick(keys)] = r.chance(0.5) ? obj({ x: str }) : { type: 'boolean' };
  return A.setSchema(name, obj(fields), r.chance(0.4) ? { allowLoss: true } : undefined);
}
