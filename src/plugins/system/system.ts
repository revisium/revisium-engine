// System fields on the keyword `x-sys`: a schema says `{ "$ref": "builtin:createdAt" | "builtin:updatedAt" |
// "builtin:id" | "builtin:version" }` (built-ins this plugin ships). Nothing of them is stored: a write strips them (a sent
// value is ignored, the field may be omitted), a read shows the facts of the row version: createdAt = the row's first
// write, updatedAt = the last change of its data (the base's columns), id = the row id, version = the `version` of `get`.
import { EngineError } from '../../engine/foundation/types/types.ts';
import {
  COLUMN,
  SYS,
  fields,
  get,
  map,
  plain,
  projected,
  set,
  type Node,
  type Plugin,
  type Shown,
} from '../authoring.ts';

type Kind = 'createdAt' | 'updatedAt' | 'id' | 'version';
type Sys = { kind: Kind; keys: string[]; from: number }[];
const unsupported = (why: string) => new EngineError('unsupported', `system field ${why}`);

// The system fields of a tree; `from`: the length of the path's first projected prefix (the place a write strips, a read
// makes when its parent is there).
const sysFields = (nodes: Node[]): Sys =>
  fields(nodes, SYS).map((f) => {
    if (f.keys.includes('*')) throw unsupported(`inside an array item: ${f.path}`);
    const at = (i: number) => nodes.find((n) => n.path?.join() === f.keys.slice(0, i + 1).join());
    return { kind: f.value as Kind, keys: f.keys, from: f.keys.findIndex((_, i) => projected(nodes, at(i))) + 1 };
  });

const drop = (k: string) => (h: unknown) =>
  plain(h) ? Object.fromEntries(Object.entries(h).filter(([x]) => x !== k)) : h;
const strip = (data: unknown, sys: Sys) =>
  sys.reduce((d, f) => map(d, f.keys.slice(0, f.from - 1), drop(f.keys[f.from - 1])), data);
const value = (r: Shown, kind: Kind) => (kind === 'version' ? r.version : (r as Record<string, any>)[COLUMN[kind]]);
const show = <R extends Shown>(r: R, sys: Sys): R => ({
  ...r,
  data: sys.reduce(
    (d, f) => (f.from === 1 || plain(get(d, f.keys.slice(0, f.from - 1))) ? set(d, f.keys, value(r, f.kind)) : d),
    r.data,
  ),
});
// Per node with a data place: its identity (a system field: its use site), and whether it is a system field.
const kinds = (ns: Node[]) =>
  new Map(ns.filter((n) => n.path).map((n) => [SYS in n.schema ? n.site?.at(-2) : n.schema['x-id'], SYS in n.schema]));

export const system: Plugin = {
  keyword: SYS,
  builtins: Object.fromEntries(
    (['createdAt', 'updatedAt', 'id', 'version'] as Kind[]).map((k) => [
      `builtin:${k}`,
      { 'x-definition': { version: 1 }, 'x-id': `sys.${k}`, type: 'string', readOnly: true, [SYS]: k },
    ]),
  ),

  async prepare(_, e) {
    const sys = e.kind === 'rows' ? sysFields(e.nodes) : [];
    if (e.kind === 'rows' && sys.length) e.rows = e.rows.map((r) => ({ ...r, data: strip(r.data, sys) }));
  },

  async after(_, e) {
    // a saved schema: none in array items; no field turns from plain to system or back (its stored values)
    if (e.kind !== 'schema') return;
    sysFields(e.nodes);
    const was = kinds(e.was ?? []),
      flip = [...kinds(e.nodes)].find(([id, s]) => was.has(id) && was.get(id) !== s);
    if (flip)
      throw unsupported(
        `${flip[0]}: a field turns ${flip[1] ? 'into' : 'from'} a system field; remove it and add the other`,
      );
  },

  project: (nodes, rows) => ((sys) => (sys.length ? rows.map((r) => show(r, sys)) : rows))(sysFields(nodes)),
};

export default system;
