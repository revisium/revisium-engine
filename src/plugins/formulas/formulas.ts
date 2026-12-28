// Formulas plugin on the keyword `x-formula`, written as its kind: a field `{ "$ref": "builtin:Formula", "x-with":
// { "result": { "type": "number" }, "expression": "price * qty" } }` (the node `{ "type": "number", "x-formula":
// { "expression": … } }`) holds a value computed from its row and stored like any value, so Draft, Head and old revisions
// read it as written. A value sent for a formula field is ignored. The language is @revisium/formula: it reads, types,
// orders and computes all the formulas of a row (`compileRow`), lists what each one reads and renames what it reads. The
// engine gives it the types of the tables and the rows beyond this one, and keeps what only it knows:
// - types: a table schema as the library's ValueType; a link field (a value edge of the base) is the row it holds,
//   marked `outside` with its table; `@referrers(table.link)` are the rows of `table` whose top-level link `link` is
//   this row; a system field reads only in another row (`customer.code`, its id), a pair never;
// - write (prepare on rows): every formula of the row; the rows read beyond it are fetched between evaluations, one
//   query per kind and round; at most CAP referrers per row, more fail the read; a failed field holds its fallback;
// - after a write, rename, remove, migration or merge: every dependant row (found by the base through the read edges
//   this plugin declares, `reads`, made from the legs of the reads) is recomputed in the same Draft (cycles are refused,
//   by field, across tables);
// - createTable / migrate / table change: prepare renames moved fields in an expression that did not change; after:
//   unknown or removed dependency, cycle, wrong type = invalid_data; a renamed table is renamed in `@referrers(…)`;
// - partial commit / revert: a dependant whose stored value no longer matches, or a moved row computed from rows that
//   differ, refuses with incomplete_selection naming what to select too.
import { isDeepStrictEqual as same } from 'node:util';
import {
  compileRow,
  dependencies,
  failedRead,
  orderOf,
  parse,
  pathText,
  placeSteps,
  rename,
  typesOf,
  type FieldMove,
  type FormulaTree,
  type Leg,
  type PathStep,
  type PlacedProblem,
  type Read,
  type RowDocument,
  type RowOutcome,
  type ScalarKind,
  type ValueType,
} from '@revisium/formula';
import { EngineError, type Op, type Path, type Select } from '../../engine/foundation/types/index.ts';
import {
  EMPTY,
  FIRST_N,
  SYS,
  fields,
  followOps,
  plain,
  rewith,
  type Ctx,
  type Event,
  type Field,
  type Kind,
  type Moved,
  type Node,
  type Plugin,
  type ReadEdge,
  type Table,
} from '../authoring.ts';

const KEYWORD = 'x-formula',
  REF = 'builtin:Formula',
  WITH = 'x-with',
  ID = 'x-id';
// Formula nodes by identity: use sites passed and x-id (one definition's formula at two places = two entries); of a tree
// (the keyword) or of a document as written (the kind's use).
const formulasOf = (ns: Node[]) =>
  ns
    .filter((n) => n.path && (KEYWORD in n.schema || n.schema.$ref === REF))
    .map((n) => ({
      n,
      id: [...(n.site ?? []), n.schema[ID]].join('/'),
      keys: n.path!,
      text: (n.schema[KEYWORD] ?? n.schema[WITH]).expression as string,
    }));
const byId = (ns: Node[]) => new Map(formulasOf(ns).map((f) => [f.id, f]));
const SCALARS = ['string', 'number', 'integer', 'boolean'];
// The kind: its result type a slot (a scalar, nullable or not, and a default), its expression a value.
const formulaKind: Kind = {
  version: 1,
  typeSlot: 'result',
  params: {
    required: ['result', 'expression'],
    properties: {
      result: {
        'x-slot': true,
        type: 'object',
        required: ['type'],
        additionalProperties: false,
        properties: { type: { enum: [...SCALARS, ...SCALARS.map((t) => [t, 'null'])] }, default: {} },
      },
      expression: { type: 'string' },
    },
  },
  node: (a) => ({ ...a.result, [KEYWORD]: { expression: a.expression } }),
};
const HOLDS = ['enum', 'const', 'uniqueItems']; // constraints on a value that may hold a formula field: its fallback could break them
const CAP = 1_000; // at most 1,000 referrers a row; more: the read fails, never a part of them
const SLICE = 10; // rows computed per load when a table reads backwards: at most SLICE * (CAP + 1) referrers in memory

// The mark of a type whose data is outside the row: a link to a row of `to`, or the rows of `back` whose link `link` is it.
type Mark = { to: string } | { back: string; link: string; sort?: string };
type World = { ts: Table[]; key: string; link(table: string, path: string): string | null | undefined }; // the tables at a point
type Schema = { schema: object; nodes: Node[] }; // a table's schema (refs resolved) and its tree
type Formula = { keys: Path; fallback: unknown; nullable: boolean };
type Compiled = { document: RowDocument; formulas: Map<string, Formula>; backward: boolean }; // formulas by place
type Cache = Map<string, any>; // fetched rows: uid -> row (undefined: none), [table, link, uid] -> referrers
type Row = { id: string; uid?: string; data: unknown };

const bad = (message: string) => new EngineError('invalid_data', message);
const unsupported = (message: string) => new EngineError('unsupported', message);
const placeOf = (keys: Path) =>
  pathText(keys.map((k): PathStep => (k === '*' ? { kind: 'each' } : { kind: 'field', name: k })));
const pathOf = (keys: Path) =>
  keys
    .map((k) => (k === '*' ? '[]' : `.${k}`))
    .join('')
    .slice(1); // the base's form: a[].b
const under = (a: string, b: string) => a === b || a.startsWith(`${b}.`) || a.startsWith(`${b}[`); // place a is b or inside it
const touches = (a: string, b: string) => under(a, b) || under(b, a);
const tableOf = (w: World, name: string) => w.ts.find((t) => t.name === name)!;
const worldOf = async (ctx: Ctx): Promise<World> =>
  (([ts, es]) => ({
    ts,
    key: ts.map((t) => `${t.name}:${t.version}`).join(),
    link: (table, path) => es.find((e) => e.table === table && e.path === path)?.target,
  }))(await Promise.all([ctx.tables(), ctx.refs.edges()]));
// The node of a tree at a place in the formula's form (`lines[*].amount`); an entry (`lines[0]`) is no node's key.
const keysOf = (place: string) =>
  placeSteps(place)?.map((s) => (s.kind === 'field' ? s.name : s.kind === 'each' ? '*' : null));
const nodeAt = (nodes: Node[], place: string) =>
  ((keys) => keys && nodes.find((n) => n.path && same(n.path, keys)))(keysOf(place));
const parsed = (text: string): FormulaTree => {
  const p = parse(text);
  if (!p.ok) throw bad(`formula: ${p.problems[0].message}`);
  return p.tree;
};
const readsOf = (text: string, keys?: Path) => {
  const found = dependencies(parsed(text), keys && placeOf(keys));
  return found.ok ? found.reads : [];
};

// The type of a schema node for a formula. `other`: in a row reached outside of the formula's own (its system field
// `id` is filled); `hops`: its links lead on (not in referrers: the base's read edges have no hop after a backlink).
type Seen = { other: boolean; hops: boolean };
const UNSUPPORTED: ValueType = { kind: 'unsupported', nullable: false };
const KINDS: Record<string, ScalarKind> = { string: 'text', number: 'number', integer: 'integer', boolean: 'boolean' };
function typeAt(w: World, table: string, s: any, keys: Path, seen: Seen): ValueType {
  const types: string[] = [s?.type].flat(),
    nullable = types.includes('null'),
    to = w.link(table, pathOf(keys)),
    kind = types.map((t) => KINDS[t]).find(Boolean);
  const isPair = to === null,
    isLink = typeof to === 'string';
  if (isPair || (isLink && !seen.hops)) return UNSUPPORTED;
  if (isLink) return { ...rowType(w, to, { other: true, hops: true }), nullable, outside: { to } satisfies Mark };
  if (s && SYS in s) return seen.other && s[SYS] === 'id' ? { kind: 'text', nullable: false } : UNSUPPORTED;
  if (kind) return { kind, nullable };
  if (types.includes('object'))
    return {
      kind: 'object',
      nullable,
      field: (name) =>
        s.properties && Object.hasOwn(s.properties, name)
          ? typeAt(w, table, s.properties[name], [...keys, name], seen)
          : undefined,
    };
  if (types.includes('array'))
    return { kind: 'list', nullable, item: () => typeAt(w, table, s.items, [...keys, '*'], seen) };
  return UNSUPPORTED;
}
const rowType = (w: World, table: string, seen: Seen) => typeAt(w, table, tableOf(w, table).schema, [], seen);
// `@referrers(from.link)`: rows of table `from` whose top-level link `link` holds a row of `table`.
const referrersOf = (w: World, table: string) => (from: string, path: readonly PathStep[], sort?: string) => {
  const [step, ...rest] = path;
  const isLinkHere = step?.kind === 'field' && !rest.length && w.link(from, step.name) === table;
  if (!isLinkHere) return undefined;
  const mark: Mark = { back: from, link: step.name, sort };
  return {
    kind: 'list',
    nullable: false,
    item: () => rowType(w, from, { other: true, hops: false }),
    outside: mark,
  } as ValueType;
};

// A formula field's refusals of its place and fallback (its default, or null, or the empty value of its type).
function formulaOf(schema: object, f: Field): Formula & { text: string } {
  if (f.keys.at(-1) === '*')
    throw unsupported(`a formula field is a property of an object, not an array item: ${f.path}`);
  const holds = (i: number) => HOLDS.some((k) => k in (schemaAt(schema, f.keys.slice(0, i)) ?? {}));
  if (f.keys.some((_, i) => holds(i)))
    throw unsupported(`${HOLDS.join(', ')} on a value holding a formula field: ${f.path}`);
  const s = f.schema as any,
    kinds: string[] = [s.type].flat(),
    nullable = kinds.includes('null');
  const fallback = 'default' in s ? s.default : nullable ? null : EMPTY[kinds[0]];
  const fits =
    fallback === null
      ? nullable
      : kinds.some((k) => k === typeof fallback || (k === 'integer' && Number.isInteger(fallback)));
  if (!fits) throw bad(`the default of formula ${f.path} is not of its type`);
  return { keys: f.keys, text: String((f.value as { expression?: unknown })?.expression), fallback, nullable };
}
const schemaAt = (schema: any, keys: Path) =>
  keys.reduce((s, k) => (k === '*' ? s?.items : s?.properties?.[k]), schema);

// The formulas of a table's schema as one row document, once per schema tree and tables.
const compiled = new WeakMap<Node[], [string, Compiled]>();
function compile(w: World, table: string, s: Schema): Compiled {
  const key = `${table}\n${w.key}`,
    hit = compiled.get(s.nodes);
  if (hit?.[0] === key) return hit[1];
  const formulas = new Map(
    fields(s.nodes, KEYWORD).map((f) => ((g) => [placeOf(g.keys), g] as const)(formulaOf(s.schema, f))),
  );
  const own = typeAt(w, table, s.schema, [], { other: false, hops: true });
  const out = compileRow(new Map([...formulas].map(([place, f]) => [place, f.text])), (place) =>
    typesOf(own, place, { referrers: referrersOf(w, table) }),
  );
  if (!out.ok) throw refusal(table, formulas, out.problems[0]);
  for (const [place, r] of out.document.results)
    if (r.nullable && !formulas.get(place)!.nullable) throw bad(`formula ${place} may give null, the field may not`);
  const backward = [...out.document.reads.values()].flat().some((r) => r.legs?.[0].via);
  return compiled.set(s.nodes, [key, { document: out.document, formulas, backward }]).get(s.nodes)![1];
}
function refusal(table: string, formulas: Map<string, Formula>, p: PlacedProblem) {
  const message = `formula ${p.place ?? ''}: ${p.message}`;
  if (p.reason === 'unknown-field')
    return new EngineError('dangling_ref', message, [{ table, path: formulas.get(p.place!)!.keys }]);
  if (p.reason === 'unsupported-type') return unsupported(message);
  return bad(message);
}

// The fields a read depends on, by table: its place in this row, else the places on its legs (the link it passes, the
// field read there, the link and the sort field of referrers, names written as places).
function targets(table: string, r: Read): { table: string; place: string }[] {
  if (!r.legs) return r.place ? [{ table, place: r.place }] : [];
  return r.legs.flatMap((leg) => {
    const m = leg.via as Mark | undefined,
      at = !m ? table : 'to' in m ? m.to : m.back;
    const back =
      m && 'back' in m
        ? [m.link, leg.sortedBy]
            .filter((name) => name !== undefined)
            .map((name) => ({ table: at, place: pathText([{ kind: 'field', name }]) }))
        : [];
    return [{ table: at, place: leg.place }, ...back];
  });
}
// Every table's formulas, checked for cycles by field across tables, and the reads that leave their row (who uses whom);
// kept per set of table versions, at most 1,000 in a process (both exported for a test).
// A formula reading its own field in the item before (`@prev`) reads items computed before: no dependency.
export const graphs = new Map<string, { uses: { table: string; read: Read }[] }>();
export function graph(w: World) {
  if (graphs.has(w.key)) return graphs.get(w.key)!;
  const all = w.ts
    .filter((t) => fields(t.nodes, KEYWORD).length)
    .map((t) => ({ table: t.name, c: compile(w, t.name, t) }));
  const computed = all.flatMap(({ table, c }) => [...c.formulas.keys()].map((place) => ({ table, place })));
  const node = (t: { table: string; place: string }) => `${t.table}/${t.place}`;
  const depsOf = (table: string, place: string, reads: readonly Read[]) =>
    reads
      .filter((r) => !(r.origin.kind === 'neighbour' && r.place === place))
      .flatMap((r) => targets(table, r))
      .flatMap((d) => computed.filter((g) => g.table === d.table && touches(d.place, g.place)).map(node));
  const deps = all.flatMap(({ table, c }) =>
    [...c.document.reads].map(([place, reads]) => [node({ table, place }), depsOf(table, place, reads)] as const),
  );
  const order = orderOf(new Map(deps));
  if (!order.ok) throw bad(`formulas across tables: ${order.cycle.join(' -> ')}`);
  const uses = all.flatMap(({ table, c }) =>
    [...c.document.reads.values()].flat().flatMap((read) => (read.legs ? [{ table, read }] : [])),
  );
  if (graphs.size >= 1000) graphs.delete(graphs.keys().next().value!); // the oldest of 1,000 goes
  return graphs.set(w.key, { uses }).get(w.key)!;
}

// Its read edges (features/derive): each read that leaves the row, as the hops it follows or the backlink it aggregates.
// `name`: it observes ids (the referrers, or the id of a linked row).
function edgeOf(w: World, table: string, legs: readonly Leg[]): ReadEdge {
  const marks = legs.map((l) => l.via as Mark | undefined),
    first = marks[0];
  const back = first && 'back' in first ? { table: first.back, link: first.link } : undefined;
  const tableAt = (j: number) => (j ? (marks[j] as { to: string }).to : table);
  const hops = legs.slice(0, -1).map((leg, j) => ({
    from: tableAt(j),
    path: pathOf(nodeAt(tableOf(w, tableAt(j)).nodes, leg.place)!.path!),
    to: (marks[j + 1] as { to: string }).to,
  }));
  const last = legs.length - 1,
    readsId = !back && nodeAt(tableOf(w, tableAt(last)).nodes, legs[last].place)?.schema[SYS] === 'id';
  return { table, back, hops, name: !!back || readsId };
}
const reads = async (ctx: Ctx): Promise<ReadEdge[]> =>
  ((w) => graph(w).uses.map(({ table, read }) => edgeOf(w, table, read.legs!)))(await worldOf(ctx));

// What the library is given outside the row: a fetched row's data with a failedRead at each place its note lists and
// its id in its system id fields; the referrers in creation order (created, then uid), or by the field asked for (rows
// without a value first, equal ones in creation order); more than CAP fail the read.
const backKey = (table: string, link: string, uid: string) => JSON.stringify([table, link, uid]);
function rowData(w: World, table: string, g: any): unknown {
  if (!g) return null;
  const data = structuredClone(g.data),
    at = (keys: (string | number)[], v: unknown) => {
      const o = keys.slice(0, -1).reduce((x: any, k) => x?.[k], data);
      if (plain(o) || Array.isArray(o)) (o as any)[keys.at(-1)!] = v;
    };
  for (const e of g.note?.[KEYWORD]?.errors ?? []) at(e.path, failedRead({ reason: e.reason }));
  for (const n of tableOf(w, table).nodes)
    if (n.path && !n.path.includes('*') && n.schema[SYS] === 'id') at(n.path, g.id);
  return data;
}
const failedAt = (g: any, keys: (string | number)[]) =>
  (g.note?.[KEYWORD]?.errors ?? []).some((e: any) => same(e.path, keys));
const isEmpty = (v: unknown) => v === null || v === undefined;
// Text by code point, as the language compares it: a surrogate half ranks after every other code unit.
const unitRank = (unit: number) => (unit >= 0xd800 && unit <= 0xdfff ? unit + 0x10000 : unit);
function compareTexts(a: string, b: string) {
  let i = 0;
  while (i < a.length && i < b.length && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  if (i === a.length || i === b.length) return Math.sign(a.length - b.length);
  return Math.sign(unitRank(a.charCodeAt(i)) - unitRank(b.charCodeAt(i)));
}
function before(a: any, b: any) {
  if (isEmpty(a) || isEmpty(b)) return Number(!isEmpty(a)) - Number(!isEmpty(b));
  if (typeof a === 'string' && typeof b === 'string') return compareTexts(a, b);
  return a < b ? -1 : a > b ? 1 : 0;
}
// Each referrer as the formula sees it, with its sort key once: the value it reads there (a system id is filled, a
// failed field has no value).
function referrersData(w: World, m: Extract<Mark, { back: string }>, rows: any[]) {
  if (rows.length > CAP) return failedRead({ reason: 'limit', cap: CAP });
  const seen = rows.map((g) => {
    const data = rowData(w, m.back, g) as any;
    const key = m.sort === undefined || failedAt(g, [m.sort]) ? undefined : data?.[m.sort];
    return { data, key, created: g.created, uid: g.uid };
  });
  seen.sort((a, b) => before(a.key, b.key) || before(a.created, b.created) || before(a.uid, b.uid));
  return seen.map((r) => r.data);
}
// Evaluates the rows until nothing they read is lacking: each round fetches what the one before asked for. A row is
// evaluated again only when it lacked something; the answers of one call are made once and given to every row.
type Lack = Mark & { uid?: string };
const LACKING = failedRead('not fetched yet');
async function evaluated(ctx: Ctx, w: World, document: RowDocument, rows: Row[]) {
  const cache: Cache = new Map(),
    answers = new Map<string, unknown>(),
    outcomes: RowOutcome[] = [];
  for (let todo = rows.map((_, i) => i); todo.length;) {
    const lacking = new Map<string, Lack>();
    todo = todo.filter((i) => {
      let lacked = false;
      const outside = (via: unknown, value: unknown) => {
        const m = via as Mark,
          key = 'to' in m ? (typeof value === 'string' ? value : null) : backKey(m.back, m.link, rows[i].uid ?? '');
        const isNullLink = key === null,
          isFetched = key !== null && cache.has(key);
        if (isNullLink) return null;
        if (!isFetched) {
          lacking.set(key, { ...m, uid: rows[i].uid });
          lacked = true;
          return LACKING;
        }
        const answer = `${key}\n${'back' in m ? (m.sort ?? '') : ''}`;
        if (!answers.has(answer))
          answers.set(answer, 'to' in m ? rowData(w, m.to, cache.get(key)) : referrersData(w, m, cache.get(key)));
        return answers.get(answer);
      };
      outcomes[i] = document.evaluate(rows[i].data as Record<string, unknown>, { outside });
      return lacked;
    });
    await fetchInto(ctx, w, cache, lacking);
  }
  return { outcomes, cache };
}
// One query for all the linked rows lacking (by uid), one for each backlink (by the link index), at most CAP + 1 a row.
async function fetchInto(ctx: Ctx, w: World, cache: Cache, lacking: Map<string, Lack>) {
  const linked = [...lacking].filter(([, m]) => 'to' in m).map(([uid]) => uid);
  for (const uid of linked) cache.set(uid, undefined); // absent unless found
  if (linked.length) for (const g of await ctx.store.byUid(linked)) cache.set(g.uid, g);
  const backs = new Map<string, { table: string; link: string; uids: string[] }>();
  for (const [key, m] of lacking) {
    if (!('back' in m)) continue;
    const group = `${m.back}.${m.link}`;
    if (!backs.has(group)) backs.set(group, { table: m.back, link: m.link, uids: [] });
    backs.get(group)!.uids.push(m.uid ?? '');
    cache.set(key, []);
  }
  for (const b of backs.values())
    for (const v of await ctx.store.referring(tableOf(w, b.table).uid, b.link, b.uids, CAP + 1))
      cache.get(backKey(b.table, b.link, String(v.data[b.link])))!.push(v);
}

// Every formula of the rows: the row the library computes, a failed field's fallback at its place, the note listing the
// failures by path (array indexes as numbers) with their reason and, for `upstream`, where they began (`from`). No
// failure, or no formula: note null. Rows are computed SLICE at a time when the table reads backwards (memory bound).
async function compute<R extends Row>(ctx: Ctx, table: string, s: Schema, rows: R[]): Promise<R[]> {
  const w = await worldOf(ctx),
    c = compile(w, table, s);
  if (!c.formulas.size) return rows.map((r) => ({ ...r, note: null }));
  const out: R[] = [],
    slice = c.backward ? SLICE : rows.length;
  for (let i = 0; i < rows.length; i += slice) {
    const part = rows.slice(i, i + slice),
      { outcomes } = await evaluated(ctx, w, c.document, part);
    out.push(...part.map((r, j) => stored(c, r, outcomes[j])));
  }
  return out;
}
function stored<R extends Row>(c: Compiled, r: R, o: RowOutcome): R {
  if (!plain(r.data)) return r; // validation refuses it
  if (!o.row) throw bad(`formulas of row ${r.id}: ${o.failures[0]?.message}`);
  const errors = o.failures.map((f) => {
    const holder = f.pointer!.slice(0, -1).reduce((x: any, k) => x[k], o.row);
    holder[f.pointer!.at(-1)!] = c.formulas.get(
      placeOf(f.pointer!.map((k) => (typeof k === 'number' ? '*' : k))),
    )!.fallback;
    return { path: f.pointer, reason: f.reason, ...(f.cause !== undefined && { from: f.cause }) };
  });
  return { ...r, data: o.row, note: errors.length ? { [KEYWORD]: { errors } } : null };
}

// A save that leaves an expression as it was keeps what it reads: every field the step's ops move is renamed in it, and
// its own place moves with it. A changed expression binds by name.
function followed(text: string, keys: Path, was: Node[], ops: Op[]) {
  const moves = new Map<string, FieldMove>();
  for (const n of was) {
    const to = n.path && followOps(n.path, ops);
    if (to && !same(to, n.path)) moves.set(placeOf(n.path!), { from: placeOf(n.path!), to: placeOf(to) });
  }
  if (!moves.size) return text;
  const out = rename(parsed(text), { field: placeOf(keys), moves: [...moves.values()] });
  if (!out.ok) throw unsupported(`formula ${keys.join('.')}: ${out.problems[0].message}`);
  return out.tree.source;
}
// What each read of a formula reaches: the x-ids from the deepest node of the tree on its place up to the row, and the
// rest of the place (beyond a link).
function identity(nodes: Node[], keys: Path, text: string) {
  const deepest = (place: string) =>
    nodes
      .filter((n) => n.path?.length && under(place, placeOf(n.path)))
      .sort((a, b) => b.path!.length - a.path!.length)[0];
  const ids = (n: Node | undefined): unknown[] => (n?.path?.length ? [...ids(n.parent), n.schema[ID]] : []);
  return JSON.stringify(
    readsOf(text, keys).map(({ place = '' }) =>
      ((n) => [...ids(n), place.slice(n ? placeOf(n.path!).length : 0)])(deepest(place)),
    ),
  );
}
// A renamed table, in the `@referrers(…)` of an expression. Those reads do not depend on the place of the formula.
function renamedTable(text: string, from: string, to: string) {
  const referrers = (table: string, path: readonly PathStep[]) =>
    `@referrers(${pathText([{ kind: 'field', name: table }, ...path])})`;
  const moves = readsOf(text).flatMap(({ origin: o }) =>
    o.kind === 'referrers' && o.table === from ? [{ from: referrers(from, o.path), to: referrers(to, o.path) }] : [],
  );
  const out = moves.length ? rename(parsed(text), { moves }) : undefined;
  return out?.ok ? out.tree.source : text;
}

// After a partial commit (ctx.p = R; other = the Draft) or revert (ctx.p = the Draft; other = Head): every
// row whose formulas read a moved row (as it is on either side, or was before: membership it left), and every moved row
// with such formulas, must hold what it computes, data and note. A moved row names the rows it reads that differ, else itself.
async function checkPartial(ctx: Ctx, moved: Moved[], other: Ctx) {
  const w = await worldOf(ctx),
    uses = graph(w).uses;
  if (!uses.length) return;
  const uids = moved.filter((m) => m.id !== null || m.was !== null).map((m) => m.uid),
    add: Select[] = [];
  const byUid = (c: Ctx) => c.store.byUid(uids);
  const was = moved.flatMap((m) =>
    (m.data ?? []).map((data) => ({ uid: m.uid, tbl: m.tbl, id: (m.id ?? m.was)!, data })),
  );
  const touched = [...(await byUid(ctx)), ...(await byUid(other)), ...was];
  for (const t of w.ts) {
    const mine = touched.filter((r) => r.tbl === t.uid);
    const ids = new Set(uses.some((u) => u.table === t.name) ? mine.map((r) => r.uid) : []);
    const deps = mine.length ? await ctx.refs.dependants(t.name, mine) : new Map<string, Set<string> | null>();
    for (const [name, xs] of [[t.name, ids] as const, ...deps].filter(([, xs]) => xs!.size)) {
      const u = tableOf(w, name),
        { document } = compile(w, name, u);
      const rows = (await ctx.store.byUid([...xs!])).filter((r) => r.tbl === u.uid),
        now = await compute(ctx, name, u, rows);
      for (const [i, r] of rows.entries()) {
        if (same([now[i].data, (now[i] as any).note ?? null], [r.data, r.note ?? null])) continue;
        if (!uids.includes(r.uid)) {
          add.push({ table: name, id: r.id });
          continue;
        }
        const named = add.length;
        const [a, z] = [
          (await evaluated(ctx, w, document, [r])).cache,
          (await evaluated(other, w, document, [r])).cache,
        ]; // a moved row: name the rows it reads that differ
        const list = (m: Cache, k: string): any[] =>
            k.startsWith('[') ? (m.get(k) ?? []) : [m.get(k)].filter(Boolean),
          data = (m: Cache, k: string, u: string) => list(m, k).find((x) => x.uid === u)?.data;
        for (const k of new Set([...a.keys(), ...z.keys()]))
          for (const v of [...list(a, k), ...list(z, k)])
            if (!same(data(a, k, v.uid), data(z, k, v.uid)))
              add.push({ table: w.ts.find((t) => t.uid === v.tbl)!.name, id: v.id });
        if (add.length === named) add.push({ table: name, id: r.id }); // a mismatch with nothing to name: the row itself
      }
    }
  }
  const named = [...new Map(add.map((x) => [JSON.stringify(x), x])).values()];
  if (named.length)
    throw new EngineError(
      'incomplete_selection',
      `select also (formulas): ${named.map((a) => `${a.table}/${a.id}`).join(', ')}`,
      named.slice(0, FIRST_N),
    );
}

// A formula this save did not write that reads a field no longer there: the save removed a field in use.
function removedRead(x: unknown, e: Event) {
  const [read] = x instanceof EngineError && x.code === 'dangling_ref' ? x.subjects : [];
  const was = byId(e.kind === 'schema' ? (e.was ?? []) : []);
  const written =
    e.kind === 'schema' &&
    read?.table === e.table &&
    formulasOf(e.nodes).some((f) => same(f.keys, read.path) && was.get(f.id)?.text !== f.text);
  if (!read || written) return x;
  return new EngineError('in_use', `a removed field is read by formula ${read.table}.${read.path!.join('.')}`, [read]);
}

export const formulas: Plugin = {
  keyword: KEYWORD,
  kinds: { [REF]: formulaKind },
  derived: true,
  checkPartial,
  async prepare(ctx, e) {
    if (e.kind === 'rows') e.rows = await compute(ctx, e.table, e, e.rows);
    if (e.kind !== 'schema' || !e.was || !e.ops?.length) return;
    const was = byId(e.was),
      s = structuredClone(e.schema);
    for (const f of formulasOf(e.nodes)) {
      // nodes of the document as saved: `ptr` reaches the node in the copy
      const g = was.get(f.id),
        node = f.n.ptr
          .split('/')
          .slice(1)
          .reduce((x: any, k) => x[k], s);
      if (g?.text === f.text) node[WITH] = { ...node[WITH], expression: followed(f.text, g.keys, e.was, e.ops) };
    }
    e.schema = s;
  },
  reads,
  async after(ctx, e) {
    // schemas with their refs resolved (formulas inside definitions too); rows: features/derive recomputes dependants
    if (e.kind === 'rows' || e.kind === 'row') return;
    if (e.kind === 'table' && e.to) {
      // a table read backwards is renamed in expressions, in the table's schema or its definition
      const renamed = (expression: string) => renamedTable(expression, e.table, e.to!);
      const docs = new Set(
        (await ctx.tables()).flatMap((t) =>
          t.nodes
            .filter(
              (n) => KEYWORD in n.schema && renamed(n.schema[KEYWORD].expression) !== n.schema[KEYWORD].expression,
            )
            .map((n) => n.owner ?? t.name),
        ),
      );
      for (const d of docs)
        await ctx.setSchema(d, (raw) => rewith(raw, [REF], (a) => ({ ...a, expression: renamed(a.expression) })));
    }
    const w = await worldOf(ctx);
    try {
      graph(w); // cycles across tables
      if (e.kind === 'schema') compile(w, e.table, e);
    } catch (x) {
      throw removedRead(x, e);
    }
    if (e.kind !== 'schema') return;
    const was = byId(e.was ?? []); // a text the save left as it was (followed) reads what it read before
    for (const f of formulasOf(e.nodes)) {
      const g = was.get(f.id);
      if (
        g &&
        followed(g.text, g.keys, e.was!, e.ops ?? []) === f.text &&
        identity(e.was!, g.keys, g.text) !== identity(e.nodes, f.keys, f.text)
      )
        throw bad(
          `formula ${f.keys.join('.')}: its unchanged expression would read other fields than before (a field added or moved under a name it reads): save the field and the formula separately`,
        );
    }
  },
};

export default formulas;
