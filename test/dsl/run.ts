// The runner: every action runs on the engine and on the model, and the outcomes are compared (both accepted with equal
// normalised results, or both refused with the same code); a refused action must leave the touched Draft as it was.
// Expectations compare a read of the engine with the model, or with a literal. Checkpoints (after every commit, revert,
// fork, import and at the end) compare every branch at Draft and Head. At the end: settle, every labelled revision
// reads as when it was labelled (I8), the storage invariants. Nothing settles implicitly before a compare.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { EngineError } from '@revisium/engine';
import { DB, engine, q, type Eng } from '../harness/db.ts';
import { dangling, invariants } from '../invariants/storage.ts';
import { modelStep } from '../model/reads.ts';
import { Blind, Model, Refusal } from '../model/state.ts';
import * as A from './actions.ts';
import { atOf, engineStep, shownBranches, type Side } from './adapter.ts';

type Act = A.Act;
type Out = { ok: true; v: any } | { ok: false; code: string; subjects?: A.Sel[]; message?: string };
export class Fail extends Error {
  constructor(
    public sig: string,
    message: string,
  ) {
    super(message);
  }
}
const sorted = (xs: A.Sel[] = []) => xs.map((x) => JSON.stringify(x)).sort();
const show = (o: Out) => (o.ok ? `accepted ${JSON.stringify(o.v)}` : `refused ${o.code} ${o.message ?? ''}`);
const LITERAL: Record<string, number> = {
  see: 3,
  rows: 2,
  tables: 1,
  listedTables: 1,
  schema: 2,
  defs: 1,
  log: 2,
  order: 2,
  bundle: 3,
  result: 0,
  diff: 2,
  revisions: 1,
  branches: 0,
  draftInfo: 1,
  backlinks: 3,
  counts: 4,
  linksFrom: 3,
  references: 3,
  query: 3,
  count: 3,
  search: 3,
  find: 3,
  indexes: 2,
  jobs: 1,
  note: 3,
  history: 3,
  compare: 3,
  sets: 1,
  deleted: 0,
  projects: 0,
  freed: 0,
  job: 1,
};
const REVS = new Set(['rev', 'parent', 'head', 'forkedFrom']);
const CHECKPOINT = new Set(['commit', 'revert', 'fork', 'project', 'importFrom']);
let runs = 0;

// Equal pairs of an engine value and a model value, kept one-to-one (version tokens, revisions).
class Bij {
  private e = new Map<unknown, unknown>();
  private m = new Map<unknown, unknown>();
  constructor(private what: string) {}
  same(e: unknown, m: unknown, where: string) {
    if (e == null || m == null) {
      if ((e ?? null) === (m ?? null)) return;
    } else if (!this.e.has(e) && !this.m.has(m)) {
      this.e.set(e, m);
      this.m.set(m, e);
      return;
    } else if (this.e.get(e) === m && this.m.get(m) === e) return;
    throw new Fail(`${where.split('(')[0]}:${this.what}`, `${where}\n  ${this.what}: engine ${e} ~ model ${m}`);
  }
}

export class Session {
  m?: Model;
  side: Side;
  i = 0;
  labels = new Map<string, { e: any; m: any }>();
  frozen = new Map<string, [string, unknown]>();
  last: unknown; // the engine's result of the last write (`result` reads it)
  cut = false; // a squash or a deletion ran: a labelled revision may be gone (not_found), never changed
  tokens = new Bij('version');
  revs = new Bij('revision');
  constructor(
    e: Eng,
    model: boolean,
    private url?: string,
    drain?: string,
  ) {
    this.m = model ? new Model() : undefined;
    const L = (l: string) => this.label(l).e;
    const R = (rev: string) => [...this.labels].find(([l, x]) => x.e?.rev === rev && l[0] !== '#')?.[0] ?? '?';
    this.side = { e, p: e, prefix: `r${process.pid}x${++runs}_`, current: '', L, R, gs: [], drain };
  }
  label(l: string) {
    return this.labels.get(l) ?? assert.fail(`no label ${l}`);
  }
  async do(...steps: A.Step[]) {
    for (const x of A.flat(steps)) await this.one(x, `action ${++this.i}: ${A.print(x)}`);
  }

  async one(x: Act, where: string): Promise<void> {
    if (x.k === 'checkpoint') return this.checkpoint();
    if (x.k === 'project') await this.unchanged();
    const read = A.READS.has(x.k);
    const b = x.b ?? 'main';
    const mo = this.model(x);
    const before = !read && (x.refuse || mo?.ok === false) ? await this.fingerprint(b) : undefined;
    const eo = await this.engine(x, where);
    const fail = (kind: string, text: string) => {
      throw new Fail(
        `${x.k}:${kind}`,
        `${where}\n  ${text}\n  engine: ${show(eo)}${mo ? `\n  model:  ${show(mo)}` : ''}`,
      );
    };
    if (x.refuse) {
      if (eo.ok || eo.code !== x.refuse.code) fail('refusal', `expected refused ${x.refuse.code}`);
      if (!eo.ok && x.refuse.subjects && !isDeepStrictEqual(sorted(eo.subjects), sorted(x.refuse.subjects)))
        fail('subjects', `subjects differ, expected ${JSON.stringify(x.refuse.subjects)}`);
      if (mo?.ok) fail('model', 'the model accepts what the chain says is refused');
    } else if (mo && (eo.ok !== mo.ok || (!eo.ok && !mo.ok && eo.code !== mo.code))) fail('outcome', 'outcomes differ');
    else if (!mo && !eo.ok) fail('refused', 'refused, and the chain does not expect it');
    if (eo.ok && mo?.ok) this.match(x, eo.v, mo.v, where, fail);
    if (eo.ok && read && x.a.length > LITERAL[x.k]) {
      const literal = x.a[LITERAL[x.k]];
      const got = this.literal(x.k, eo.v);
      if (!isDeepStrictEqual(got, literal))
        fail('literal', `expected ${JSON.stringify(literal)}, read ${JSON.stringify(got)}`);
    }
    const after = !eo.ok && !read ? await this.fingerprint(b) : undefined;
    if (after && !isDeepStrictEqual(after, before))
      fail(
        'changed',
        `a refusal changed the Draft: ${JSON.stringify(before)} → ${JSON.stringify(after)}`.slice(0, 600),
      );
    if (eo.ok && !read) this.last = eo.v;
    if (eo.ok && /^(squash|purge|delete[BP])/.test(x.k) && !A.optsOf(x).dry) this.cut = true;
    if (eo.ok) await this.labelled(x, eo.v, mo?.ok ? mo.v : undefined);
    if (eo.ok && this.m && CHECKPOINT.has(x.k)) await this.checkpoint();
    if (eo.ok && mo?.ok && x.k === 'commit') {
      this.labels.set('#parent', { e: { rev: eo.v.parent }, m: { rev: mo.v.parent } });
      await this.one(A.diff(A.rev('#parent'), A.head(b)), `${where}: diff over the commit`);
    }
  }

  private model(x: Act): Out | undefined {
    if (!this.m || A.UNMODELLED.has(x.k) || A.optsOf(x).dry) return undefined; // not modelled, changes nothing
    if (x.call?.expectDraft || (x.nowait && this.side.drain)) this.m = undefined; // a Draft version, a queued job: literals decide
    if (!this.m) return undefined;
    try {
      return { ok: true, v: modelStep(this.m, x, (l) => this.label(l).m) };
    } catch (e) {
      if (e instanceof Refusal) return { ok: false, code: e.code, subjects: e.subjects };
      if (!(e instanceof Blind)) throw e;
      this.m = undefined; // not modelled: from here on the chain's literals decide
      return undefined;
    }
  }
  private async engine(x: Act, where: string): Promise<Out> {
    if (x.k === 'result') return { ok: true, v: this.last };
    try {
      return { ok: true, v: await engineStep(this.side, x) };
    } catch (e) {
      if (e instanceof EngineError) return { ok: false, code: e.code, subjects: e.subjects, message: e.message };
      throw new Fail(`${x.k}:crash`, `${where}\n  ${(e as Error).stack}`);
    }
  }
  private async labelled(x: Act, e: any, m: any) {
    const labelledBy = ['exportTo', 'corrupt', 'draftVersion', 'schemaVersion', 'defVersion'];
    const label = labelledBy.includes(x.k) ? (x.a[1] as string) : A.optsOf(x).label;
    if (!label) return;
    this.labels.set(label, { e, m });
    if (x.k === 'commit' || x.k === 'publishSet')
      this.frozen.set(label, [this.side.current, await this.whole(A.rev(label))]);
  }

  // Engine and model values side by side: versions and revisions as one-to-one pairs, the rest equal.
  private match(x: Act, e: any, m: any, where: string, fail: (k: string, t: string) => void) {
    const walk = (e: any, m: any, key = ''): void => {
      if (key === 'version') return this.tokens.same(e, m, where);
      if (REVS.has(key)) return this.revs.same(e ?? null, m?.n ?? null, where);
      if (key !== 'data' && x.k !== 'schema' && x.k !== 'defs' && m && typeof m === 'object') {
        if (Array.isArray(m) && (!Array.isArray(e) || e.length !== m.length)) fail('read', 'lengths differ');
        for (const k of Object.keys(m)) walk(e?.[k], m[k], k);
      } else if (!isDeepStrictEqual(e, m)) fail('read', `${key || 'values'} differ`);
    };
    walk(e, m);
  }
  private literal(k: string, v: any): unknown {
    const labelOf = this.side.R;
    if (k === 'see') return v?.data ?? null;
    if (k === 'rows') return Object.fromEntries(v.map((r: any) => [r.id, r.data]));
    if (k === 'revisions') return v.map((r: any) => (r.message ? `${labelOf(r.rev)}: ${r.message}` : labelOf(r.rev)));
    if (k === 'history')
      return v.map(
        (h: any) =>
          `${h.rev === null ? 'draft' : labelOf(h.rev)} ${h.kind ?? 'rows'}${h.rows === undefined ? '' : ` ${h.rows}`}${h.renamedFrom ? ` from ${h.renamedFrom}` : ''}`,
      );
    if (k === 'branches') return v.map((r: any) => r.name);
    return k === 'result' && v?.done !== undefined ? v.result : v; // an operation: its result
  }

  // Every branch at Draft and Head, against the model.
  async checkpoint(points: A.Point[] = []) {
    await this.one(A.branches(), 'checkpoint: branches');
    for (const b of this.m ? this.m.cur.branches.keys() : []) points.push(A.draft(b), A.head(b));
    for (const p of points) {
      await this.one(A.tables(p), `checkpoint: tables ${A.print(A.tables(p))}`);
      await this.one(A.defs(p), `checkpoint: ${A.print(A.defs(p))}`);
      for (const t of this.m!.snapAt(p, (l) => this.label(l).m).values()) {
        if (t.def) continue;
        await this.one(A.schema(p, t.name), `checkpoint: ${A.print(A.schema(p, t.name))}`);
        await this.one(A.rows(p, t.name), `checkpoint: ${A.print(A.rows(p, t.name))}`);
      }
    }
    for (const b of this.m ? this.m.cur.branches.keys() : []) {
      await this.one(A.revisions(b), `checkpoint: revisions ${b}`);
      await this.one(A.draftInfo(b), `checkpoint: draftInfo ${b}`);
      await this.one(A.diff(A.head(b), A.draft(b)), `checkpoint: diff of ${b}`);
    }
  }
  // What the engine shows at a point: every table's schema and rows (versions included), or the refusal's code.
  async whole(p: A.Point): Promise<unknown> {
    const read = async (x: Act) =>
      engineStep(this.side, x).catch((e) => (e instanceof EngineError ? e.code : Promise.reject(e)));
    const names = await read(A.tables(p));
    if (!Array.isArray(names)) return names;
    return Promise.all(names.map(async (t: string) => [t, await read(A.schema(p, t)), await read(A.rows(p, t))]));
  }
  async fingerprint(b: string) {
    const version = await this.side.p.draft(b).then(
      (d) => d.version,
      (e: EngineError) => e.code,
    );
    return [version, await this.whole(A.draft(b))];
  }

  // I8: every labelled revision of the current project reads as when it was committed.
  private async unchanged() {
    for (const [label, [project, then]] of this.frozen) {
      if (project !== this.side.current) continue;
      const now = await this.whole(A.rev(label));
      if (!isDeepStrictEqual(now, then) && !(this.cut && now === 'not_found'))
        throw new Fail('I8', `I8: revision ${label} reads otherwise than when committed`);
    }
  }
  async end() {
    await this.one(A.settle(), 'end: settle');
    if (this.m) {
      const revs = [...this.labels].filter(([, v]) => v.m?.rev?.project === this.m!.cur.name).map(([l]) => A.rev(l));
      await this.checkpoint(revs);
    }
    await this.unchanged();
    const [{ id }] = await q('select id from project where name = $1', [this.side.current], this.url);
    const points: A.Point[] = [];
    for (const [label, [project]] of this.frozen)
      if (project === this.side.current && (await this.whole(A.rev(label))) !== 'not_found') points.push(A.rev(label));
    const branches = await shownBranches(this.side.p).then((bs) =>
      bs.flatMap((b) => [A.draft(b.name), A.head(b.name)]),
    );
    const at = (p: A.Point) => atOf(this.side, p);
    const bad = [
      ...(await invariants(id, this.url)),
      ...(await dangling(this.side.p, [...branches, ...points].map(at))),
    ];
    if (bad.length) throw new Fail(`invariant:${bad[0].split(' ')[0]}`, bad.join('\n'));
  }
}

// paused: an engine without a worker (jobs wait for `settle`, which runs them), on a database of its own unless `url`
// names one (no other chain's worker takes its jobs); scanLimit: the engine's
export type Options = {
  engine?: Eng;
  url?: string;
  model?: boolean;
  project?: string;
  skip?: string;
  paused?: true;
  scanLimit?: number;
};
let pausedChains = 0;
export async function session(o: Options = {}): Promise<Session> {
  const url = o.url ?? (o.paused ? `${DB}_paused${++pausedChains}` : undefined);
  const e = o.engine ?? (await engine(url, { ...(o.paused && { worker: false }), scanLimit: o.scanLimit }));
  const s = new Session(e, o.model ?? true, url, o.paused && url);
  await s.do(A.project(o.project ?? 'p'));
  return s;
}
export async function runChain(steps: A.Step[], o: Options = {}): Promise<Session> {
  const s = await session(o);
  await s.do(...steps);
  await s.end();
  return s;
}
export const chain = (name: string, steps: A.Step[], o: Options = {}) =>
  void test(name, { skip: o.skip }, async () => void (await runChain(steps, o)));

// Regression and feature tests (counted apart): where the literals of the revision, times and diff count reads stand.
Object.assign(LITERAL, { revision: 1, times: 3, diffSummary: 2 });
