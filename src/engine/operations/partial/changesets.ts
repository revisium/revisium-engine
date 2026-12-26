// Change sets: a named, saved selection of Draft changes, kept on the branch row (`branch.sets`: name ->
// items, partial.ts) while the Draft lives (a full commit or revert clears it). Items are by uid, so a set follows
// renames. An item is live while its row (or table) is a change Head -> Draft; only live items are shown, published
// (a partial commit, partial.ts) or reverted, and the next write of the sets keeps only those. A row is in one set at a time.
import { EngineError, type ChangeSetInfo, type Select } from '../../foundation/types/types.ts';
import { catalog } from '../../data/tables/catalog.ts';
import { items, type Item } from './partial.ts';
import { setsOf, storeSets } from './store/changesets.ts';
import { changedRows, diffRows } from '../../versioning/versions/store/versions.ts';
import { uniq } from '../../foundation/kit/data.ts';
import type { Point, Q } from '../../foundation/db/store.ts';

const key = (i: Item) => i.u ?? i.t;

// The sets of the Draft `p` (none at any other point) with their live items, and the conversions between items and selections.
export async function changeSets(q: Q, p: Point) {
  const {
    rows: [b],
  } = await setsOf(q, p.branch);
  const head: Point = { branch: p.branch, rev: b.head };
  const changed = await changedRows(q, head, p);
  const touched = new Set(changed.flatMap((c) => [c.uid, c.tbl]));
  const cat = [...(await catalog(q, head)).content, ...(await catalog(q, p)).content];
  const names = new Map(cat.map((r) => [r.uid, r.id]));
  const byName = new Map(cat.map((r) => [r.id, r.uid])); // a Draft name wins
  const sets = new Map(
    Object.entries<Item[]>(String(b.draft) === String(p.rev) ? b.sets : {}).map(([name, xs]) => [
      name,
      xs.filter((i) => touched.has(key(i)) && !b.left.includes(key(i))), // a row that left never comes back
    ]),
  );

  const of = (name: string) => {
    if (!sets.has(name)) throw new EngineError('not_found', `no such change set: ${name}`);
    return sets.get(name)!;
  };
  const select = (i: Item): Select => {
    const c = changed.find((x) => x.uid === i.u);
    return c
      ? { table: names.get(i.t)!, id: (c.to_id ?? c.from_id)!, ...(i.path ? { path: i.path } : {}) }
      : { table: names.get(i.t)! };
  };
  // A table by its Draft or Head name; a row by its Draft or Head id.
  const resolve = (sel: Select[]) =>
    items(
      sel,
      (n) => byName.get(n),
      (t, id) => changed.find((x) => x.tbl === t && (x.to_id === id || x.from_id === id))?.uid,
    );
  const store = (m: Map<string, Item[]>) =>
    storeSets(q, p.branch, Object.fromEntries([...m].map(([n, xs]) => [n, uniq(xs)])));
  const save = (name: string, xs: Item[]) => store(new Map([...sets, [name, xs]]));

  return {
    items: of,
    create: (name: string) => {
      if (sets.has(name)) throw new EngineError('exists', `change set exists: ${name}`);
      return save(name, []);
    },
    add(name: string, sel: Select[]) {
      const mine = of(name);
      const xs = resolve(sel);
      for (const i of xs)
        for (const [other, ys] of sets)
          if (other !== name && ys.some((x) => key(x) === key(i)))
            throw new EngineError('exists', `already in change set ${other}`, [select(i)]);
      return save(name, [...mine, ...xs]);
    },
    remove(name: string, sel: Select[]) {
      // a row without path: every item of that row
      const gone = resolve(sel);
      return save(
        name,
        of(name).filter(
          (x) => !gone.some((g) => key(g) === key(x) && (!g.path || JSON.stringify(g.path) === JSON.stringify(x.path))),
        ),
      );
    },
    async list(): Promise<ChangeSetInfo[]> {
      const diff = sets.size ? await diffRows(q, head, p) : [];
      return [...sets].map(([name, xs]) => {
        const sel = xs.map(select);
        return {
          name,
          select: sel,
          changes: diff.filter((c) => sel.some((s) => s.table === c.table && (s.id === undefined || s.id === c.id))),
        };
      });
    },
    // Every set keeps only its live items; `drop` (a published or dropped set) leaves the Draft.
    prune: (drop?: string) => store(new Map([...sets].filter(([n]) => n !== drop))),
  };
}
