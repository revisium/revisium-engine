import { EngineError, type ChangeSetInfo, type Select } from '../../foundation/types/types.ts';
import { uniq } from '../../foundation/kit/data.ts';
import type { Point, Q } from '../../foundation/db/index.ts';
import { catalog } from '../../data/tables/catalog.ts';
import { changedRows, diffRows } from '../../versioning/versions/index.ts';
import { items, type Item } from './selection.ts';
import { setsOf, storeSets } from './store/changesets.ts';

type Changed = Awaited<ReturnType<typeof changedRows>>[number];

// The change sets of a Draft with their live items: an item lives while its row (or table) is a change Head -> Draft.
type Sets = {
  q: Q;
  p: Point;
  head: Point;
  changed: Changed[];
  names: Map<string, string>;
  byName: Map<string, string>;
  sets: Map<string, Item[]>;
};

const key = (i: Item) => i.u ?? i.t;

// The sets of the Draft `p` (none at any other point), and the operations on them.
export async function changeSets(q: Q, p: Point) {
  const sets = await readSets(q, p);
  return {
    items: (name: string) => setItems(sets, name),
    create: (name: string) => createSet(sets, name),
    add: (name: string, sel: Select[]) => addToSet(sets, name, sel),
    remove: (name: string, sel: Select[]) => removeFromSet(sets, name, sel),
    list: () => listSets(sets),
    // Every set keeps only its live items; `drop` (a published or dropped set) leaves the Draft.
    prune: (drop?: string) => storeAll(sets, new Map([...sets.sets].filter(([n]) => n !== drop))),
  };
}

async function readSets(q: Q, p: Point): Promise<Sets> {
  const {
    rows: [b],
  } = await setsOf(q, p.branch);
  const head: Point = { branch: p.branch, rev: b.head };
  const changed = await changedRows(q, head, p);
  const touched = new Set(changed.flatMap((c) => [c.uid, c.tbl]));
  const cat = [...(await catalog(q, head)).content, ...(await catalog(q, p)).content];
  const stored = String(b.draft) === String(p.rev) ? b.sets : {};
  // a row that left never comes back
  const live = (i: Item) => touched.has(key(i)) && !b.left.includes(key(i));
  return {
    q,
    p,
    head,
    changed,
    names: new Map(cat.map((r) => [r.uid, r.id])),
    byName: new Map(cat.map((r) => [r.id, r.uid])),
    sets: new Map(Object.entries<Item[]>(stored).map(([name, xs]) => [name, xs.filter(live)])),
  };
}

function setItems(s: Sets, name: string): Item[] {
  if (!s.sets.has(name)) {
    throw new EngineError('not_found', `no such change set: ${name}`);
  }

  return s.sets.get(name)!;
}

function createSet(s: Sets, name: string) {
  if (s.sets.has(name)) {
    throw new EngineError('exists', `change set exists: ${name}`);
  }

  return save(s, name, []);
}

// A row is in one set at a time.
function addToSet(s: Sets, name: string, sel: Select[]) {
  const mine = setItems(s, name);
  const xs = resolve(s, sel);
  for (const i of xs) {
    const other = [...s.sets].find(([n, ys]) => n !== name && ys.some((x) => key(x) === key(i)));
    if (other) {
      throw new EngineError('exists', `already in change set ${other[0]}`, [selectionOf(s, i)]);
    }
  }

  return save(s, name, [...mine, ...xs]);
}

// A row without a path: every item of that row.
function removeFromSet(s: Sets, name: string, sel: Select[]) {
  const gone = resolve(s, sel);
  const removed = (x: Item) =>
    gone.some((g) => key(g) === key(x) && (!g.path || JSON.stringify(g.path) === JSON.stringify(x.path)));
  return save(
    s,
    name,
    setItems(s, name).filter((x) => !removed(x)),
  );
}

async function listSets(s: Sets): Promise<ChangeSetInfo[]> {
  const diff = s.sets.size ? await diffRows(s.q, s.head, s.p) : [];
  return [...s.sets].map(([name, xs]) => {
    const sel = xs.map((i) => selectionOf(s, i));
    const inSet = (c: (typeof diff)[number]) =>
      sel.some((x) => x.table === c.table && (x.id === undefined || x.id === c.id));
    return { name, select: sel, changes: diff.filter(inSet) };
  });
}

// A table by its Draft or Head name; a row by its Draft or Head id.
function resolve(s: Sets, sel: Select[]): Item[] {
  const row = (t: string, id: string) =>
    s.changed.find((x) => x.tbl === t && (x.to_id === id || x.from_id === id))?.uid;
  return items(sel, { table: (n) => s.byName.get(n), row });
}

function selectionOf(s: Sets, i: Item): Select {
  const table = s.names.get(i.t)!;
  const c = s.changed.find((x) => x.uid === i.u);
  if (!c) {
    return { table };
  }

  const sel: Select = { table, id: (c.to_id ?? c.from_id)! };
  if (i.path) {
    sel.path = i.path;
  }

  return sel;
}

const save = (s: Sets, name: string, xs: Item[]) => storeAll(s, new Map([...s.sets, [name, xs]]));

const storeAll = (s: Sets, m: Map<string, Item[]>) =>
  storeSets(s.q, s.p.branch, Object.fromEntries([...m].map(([n, xs]) => [n, uniq(xs)])));
