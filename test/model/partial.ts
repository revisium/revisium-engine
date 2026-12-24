// Partial commit and revert of whole tables and rows. Blind (chains decide): a path, a migrated Draft, a row of a table the
// Draft deleted. A name selects the Draft's table, else the Head's; a table takes along the one holding its name where
// the selection lands (the Head of a commit, the Draft of a revert), and so on. The candidate (the new Head of a commit, the
// Draft of a revert) takes the selected parts of the other side; it must hold every linked table, link target and
// definition (incomplete_selection). A commit equal to Head is no_changes; selected versions move to the new revision, keeping their tokens.
import type { Sel } from '../dsl/actions.ts';
import { links } from './links.ts';
import { Blind, LINK, copySnap, refuse, Refusal, type MRev, type Model, type Snap } from './state.ts';

export function partial(m: Model, b: string, select: Sel[], commit: boolean) {
  const br = m.branch(b);
  if (br.migrated || select.some((s) => s.path)) throw new Blind('partial: a path or a migration');
  const d = copySnap(br.draft);
  const head = br.head.snap;
  const written = (tu: number, ru: number) => writtenHere(br.gen, d, head, tu, ru);
  const [from, cand] = commit ? [d, copySnap(head)] : [head, copySnap(d)];
  const holder = (s: Snap, n?: string) => [...s.values()].find((t) => t.name === n && !t.def)?.uid;
  // a table takes along the one holding its name where the selection lands (a name is never held twice)
  const along = (tu: number): number[] => {
    const next = holder(cand, from.get(tu)?.name);
    return next === undefined || next === tu ? [tu] : [tu, ...along(next)];
  };
  const picked: { tu: number; ru?: number }[] = select.flatMap(({ table, id }) => {
    const tu = holder(d, table) ?? holder(head, table) ?? refuse('not_found');
    if (id === undefined) return along(tu).map((x) => ({ tu: x }));
    const byId = (s: Snap) => [...(s.get(tu)?.rows.values() ?? [])].find((r) => r.id === id && written(tu, r.uid));
    return [{ tu, ru: (byId(d) ?? byId(head))?.uid ?? refuse('not_found') }];
  });
  const tookAlong = commit ? takenAlong(picked, select, d, head) : [];
  picked.sort((x, y) => Number(!!x.ru) - Number(!!y.ru)); // tables first
  if (picked.some((x) => x.ru && head.has(x.tu) && !d.has(x.tu))) throw new Blind('partial: a deleted table');
  if (commit && picked.some((x) => x.ru && !head.has(x.tu) && !picked.some((y) => y.tu === x.tu && !y.ru)))
    refuse('incomplete_selection');
  for (const { tu, ru } of picked) {
    const t = from.get(tu);
    if (ru === undefined) t ? cand.set(tu, { ...t, rows: new Map(t.rows) }) : cand.delete(tu);
    else if (t?.rows.has(ru)) cand.get(tu)!.rows.set(ru, t.rows.get(ru)!);
    else cand.get(tu)?.rows.delete(ru);
  }
  if (idHeldTwice(cand)) refuse('incomplete_selection');
  if (commit && m.sameSnap(cand, head)) refuse('no_changes');
  const names = new Set([...cand.values()].map((t) => t.name));
  for (const t of cand.values())
    for (const [, to] of JSON.stringify(t.doc)
      .replace(LINK, '"x-link":"$1"')
      .matchAll(/"(?:x-link|\$ref)":"([^"]*)"/g))
      if (!names.has(to)) refuse('incomplete_selection');
  try {
    links(m).removable(cand);
  } catch (e) {
    throw e instanceof Refusal ? new Refusal('incomplete_selection') : e;
  }
  m.tag(commit ? 'partial commit' : 'partial revert');
  if (!commit) return ((br.draft = cand), { done: true });
  const r: MRev = { n: m.next(), parent: br.head, branch: b, snap: cand, project: m.cur.name };
  m.cur.revs.push(r);
  [br.head, br.draft] = [r, d];
  return { rev: r, parent: r.parent, ...(tookAlong.length ? { along: tookAlong } : {}) };
}

// Regression and feature tests (counted apart): partial commits, to the end of the file.
// A version written in this Draft and not published yet (a partial commit moves versions, keeping their tokens).
function writtenHere(gen: number, d: Snap, head: Snap, tu: number, ru: number) {
  const token = (s: Snap) => s.get(tu)?.rows.get(ru)?.token;
  return (token(d)?.startsWith(`${gen}|`) ?? true) && token(d) !== token(head);
}
// A selection whose result holds one id twice in a table.
function idHeldTwice(s: Snap) {
  return [...s.values()].some((t) => new Set([...t.rows.values()].map((r) => r.id)).size < t.rows.size);
}
// A commit's selected row takes along the Head row holding its Draft id, and so on (as tables do); what was
// taken along: the tables first (by their Draft name), then the rows (by the id they held).
function takenAlong(picked: { tu: number; ru?: number }[], select: Sel[], d: Snap, head: Snap): Sel[] {
  const name = (tu: number) => (d.get(tu) ?? head.get(tu))!.name;
  const holder = (s: Snap, n: string) => [...s.values()].find((t) => t.name === n && !t.def)?.uid;
  const selected = new Set(
    select.filter((s) => s.id === undefined).map((s) => holder(d, s.table) ?? holder(head, s.table)),
  );
  const tables = picked.filter((x) => x.ru === undefined && !selected.has(x.tu)).map((x) => ({ table: name(x.tu) }));
  const rows: Sel[] = [];
  for (const { tu, ru } of picked) {
    const id = ru === undefined ? undefined : d.get(tu)?.rows.get(ru)?.id;
    const other = [...(head.get(tu)?.rows.values() ?? [])].find((r) => r.id === id && r.uid !== ru);
    if (id === undefined || !other || picked.some((x) => x.ru === other.uid)) continue;
    picked.push({ tu, ru: other.uid });
    rows.push({ table: name(tu), id });
  }
  return [...tables, ...rows];
}
