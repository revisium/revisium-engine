// Schemas in the model, kept narrow: definitions by name (a table validates through them), and the two migration steps
// whose outcome is cheap to predict: add or remove a top-level field of a table. Anything else (paths into objects or
// arrays, move, cast, definition ops, document saves) makes the model blind: targeted chains decide with literals.
import { links } from './links.ts';
import { valid, write } from './rows.ts';
import { OPTS } from '../dsl/actions.ts';
import { Blind, canon, refuse, same, type MBranch, type MRow, type MTable, type Model, type Snap } from './state.ts';

type Doc = { properties: Record<string, object>; required?: string[] };
type FieldOp = { op: string; table?: string; path: string[]; schema?: object; default?: unknown };
const modelled = (o: FieldOp) =>
  (o.op === 'add' || o.op === 'remove') &&
  o.table !== undefined &&
  o.path.length === 1 &&
  !/"x-|\$ref/.test(JSON.stringify(o.schema ?? {}));

const uses = (t: MTable, ref: string) => JSON.stringify(t.doc).includes(`"$ref":"${ref}"`);

export function schemaWrites(m: Model) {
  const step = (s: Snap, br: MBranch, o: FieldOp, loss: boolean) => {
    const t = m.table(s, o.table!);
    const doc = structuredClone(t.doc) as Doc;
    const k = o.path[0];
    if (o.op === 'add') {
      if (k in doc.properties) refuse('invalid_data', [{ table: t.name }]);
      doc.properties[k] = o.schema!;
      doc.required = [...(doc.required ?? []), k];
    } else {
      if (!(k in doc.properties)) refuse('not_found');
      delete doc.properties[k];
      doc.required = doc.required?.filter((x) => x !== k);
      const lost = [...t.rows.values()].filter((r) => pending(br, t, r, k));
      if (lost.length) m.tag(loss ? 'pending values erased with consent' : 'pending values refused');
      if (lost.length && !loss)
        refuse(
          'data_loss',
          lost.map((r) => ({ table: t.name, id: r.id })),
        );
    }
    const after: MTable = { ...t, doc };
    s.set(t.uid, after);
    for (const r of t.rows.values()) {
      const data = { ...(r.data as object) } as Record<string, unknown>;
      if (o.op === 'add') data[k] = 'default' in o ? o.default : empty(o.schema);
      else delete data[k];
      valid(m, s, after, r.id, links(m).project(s, after, data));
      write(m, br, after, r, r.id, data);
    }
  };
  return {
    setSchema: (b: string, name: string, doc: Doc, o: SaveOptions = {}) => rewritten(m, step, b, name, doc, o),
    migrate: (b: string, ops: FieldOp[], o: { allowLoss?: boolean; cast?: string } = {}) =>
      m.edit(b, (s, br) => {
        if (br.migrated) {
          m.tag('second migration refused');
          refuse('migration_pending');
        }
        if (!ops.every(modelled) || o.cast) throw new Blind('migration');
        for (const op of ops) step(s, br, op, !!o.allowLoss);
        for (const op of ops) m.tag(op.op === 'add' ? 'field added' : 'field removed');
        br.migrated = true;
        return { done: true };
      }),
    def: (b: string, name: string, doc: object) =>
      m.edit(b, (s) => {
        if (/"x-|\$ref|\$defs/.test(JSON.stringify(doc))) throw new Blind('definition keyword');
        if (m.defUid(s, `project:${name}`) >= 0) refuse('exists');
        const uid = m.next();
        s.set(uid, { uid, name: `project:${name}`, doc, rows: new Map(), def: true });
        return {};
      }),
    deleteDef: (b: string, name: string) =>
      m.edit(b, (s) => {
        const uid = m.defUid(s, `project:${name}`);
        if (uid < 0) refuse('not_found');
        const users = [...s.values()].filter((t) => uses(t, `project:${name}`));
        if (users.length)
          refuse(
            'in_use',
            users.map((t) => ({ table: t.name })),
          );
        s.delete(uid);
        return {};
      }),
  };
}

// Regression and feature tests (counted apart): pending values, to the end of the file.
// A value of a row edited in this Draft (a version written here) that is not the Head's is pending: a step that erases it
// needs consent (a committed value is never a loss).
function held(r: MRow | undefined, k: string) {
  return (r?.data as Record<string, unknown> | undefined)?.[k] ?? null;
}
function pending(br: MBranch, t: MTable, r: MRow, k: string) {
  const head = br.head.snap.get(t.uid)?.rows.get(r.uid);
  return r.token.startsWith(`${br.gen}|`) && held(r, k) !== null && canon(held(r, k)) !== canon(held(head, k));
}

// Document saves.
// The value an added field without an op `default` gets: its node's default, else the empty value of its type.
const EMPTY: Record<string, unknown> = { string: '', number: 0, integer: 0, boolean: false, array: [] };
function empty(s: any): unknown {
  if ('default' in s) return s.default;
  if (s.type !== 'object') return EMPTY[s.type] ?? null;
  return Object.fromEntries((s.required ?? []).map((k: string) => [k, empty(s.properties[k])]));
}

// A document save over a table, as far as the model predicts it (in the model's own words): a root
// member written as stored stays (an id-free node at a stored place is that node), one written with a value of another
// kind is removed and added, a new one is added, a missing one removed; a document as stored changes nothing. Anything else (a cast, a member changed in place,
// optional members, other keywords) makes the model blind.
type SaveOptions = { allowLoss?: boolean; cast?: string };
type Step = (s: Snap, br: MBranch, o: FieldOp, loss: boolean) => void;
const kindOf = (s: any) => (['string', 'number', 'integer'].includes(s.type) ? 'scalar' : s.type);
const rest = (d: Doc) => canon({ ...d, properties: undefined, required: undefined });
function rewritten(m: Model, step: Step, b: string, name: string, doc: Doc, o: SaveOptions) {
  return m.edit(b, (s, br) => {
    const was = m.table(s, name).doc as Doc;
    if (canon(doc) === canon(was)) return (m.tag('document saved unchanged'), { done: true }); // changes nothing
    const keys = Object.keys(doc.properties);
    if (o.cast || !same(doc.required, keys) || rest(doc) !== rest(was)) throw new Blind('document');
    const kept = (k: string) => k in was.properties && canon(was.properties[k]) === canon(doc.properties[k]);
    const recast = (k: string) => k in was.properties && kindOf(was.properties[k]) === kindOf(doc.properties[k]);
    const changed = keys.filter((k) => !kept(k));
    if (changed.some(recast)) throw new Blind('document: a cast or a member changed in place');
    const gone = Object.keys(was.properties).filter((k) => !keys.includes(k) || !kept(k));
    const ops = [
      ...gone.map((k) => ({ op: 'remove', path: [k] })),
      ...changed.map((k) => ({ op: 'add', path: [k], schema: doc.properties[k] })),
    ];
    if (!ops.every((x) => modelled({ ...x, table: name }))) throw new Blind('document: a keyword');
    for (const x of ops) step(s, br, { ...x, table: name }, !!o.allowLoss);
    s.set(m.table(s, name).uid, { ...m.table(s, name), doc: structuredClone(doc) });
    m.tag('document saved over a table');
    br.migrated = true;
    return { done: true };
  });
}

// A document's version: its identity and content, as the engine's (a rename keeps it, a
// document saved back to an earlier state has its earlier version). A document write with `expect` checks it first
// (style rule 16); `setDef`, `patchDef` and `patchSchema` are blind after that check. `asRead` (dsl/schema.ts): the
// Draft's document as read, fed back.
export const docVersion = (t: MTable) => `doc ${t.uid}.${canon(t.doc)}`;
type Kind = 'table' | 'def';
type Writes = Record<string, (b: string, ...a: any[]) => unknown>;
const DOCUMENT_WRITES: Record<string, Kind> = {
  setSchema: 'table',
  patchSchema: 'table',
  renameTable: 'table',
  deleteTable: 'table',
  setDef: 'def',
  patchDef: 'def',
  deleteDef: 'def',
};
export function versioned(m: Model, L: (label: string) => any, writes: Writes): Writes {
  const catalogName = (kind: Kind, name: string) => (kind === 'def' ? `project:${name}` : name);
  const documentOf = (b: string, kind: Kind, name: string) =>
    [...m.branch(b).draft.values()].find((t) => !!t.def === (kind === 'def') && t.name === catalogName(kind, name));
  const checkedWrite =
    (k: string, kind: Kind) =>
    (b: string, ...a: any[]) => {
      const t = documentOf(b, kind, a[0]);
      const expect: string | undefined = a[OPTS[k]]?.expect;
      const stale = expect !== undefined && (t && docVersion(t)) !== L(expect).version;
      if (stale) refuse('conflict', [{ table: catalogName(kind, a[0]) }]);
      if (a[1]?.asRead) a[1] = t!.doc;
      if (!writes[k]) throw new Blind(k);
      return writes[k](b, ...a);
    };
  const versionRead = (kind: Kind) => (b: string, name: string) => ({
    version: docVersion(documentOf(b, kind, name) ?? refuse('not_found')),
  });
  const checked = Object.entries(DOCUMENT_WRITES).map(([k, kind]) => [k, checkedWrite(k, kind)]);
  return {
    ...writes,
    ...Object.fromEntries(checked),
    schemaVersion: versionRead('table'),
    defVersion: versionRead('def'),
  };
}
