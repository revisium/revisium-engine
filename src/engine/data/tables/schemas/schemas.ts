import { Ajv, type ValidateFunction } from 'ajv';
import { EngineError } from '../../../foundation/types/types.ts';
import { DEFINITION, refsIn, resolve } from '../../../foundation/schema-model/definitions.ts';
import { DIALECT, SLOT, nodes, type Node, type Refs } from '../../../foundation/schema-model/tree.ts';
import { storedView } from '../../../foundation/schema-model/stored.ts';
import type { Point, Q, Stored } from '../../../foundation/db/index.ts';
import type { Kind, Plugin } from '../../../runtime/plugin-host/index.ts';
import { catalog, tableRow } from '../catalog.ts';
import { kindOf } from '../names.ts';
import { refuseUnhandledPlaces } from './placement.ts';

export type Tree = { resolved: object; nodes: Node[]; check: ValidateFunction };

const KEPT = 1000;

export class Schemas {
  // A schema's `$id` is not a global name: two tables may share one.
  private readonly ajv = new Ajv({ addUsedSchema: false });
  readonly compiled = new Map<string, ValidateFunction>();
  private readonly trees = new Map<string, Tree>();
  readonly shipped: Refs;
  readonly kinds: Refs;

  constructor(private readonly plugins: Plugin[]) {
    for (const k of [...plugins.map((p) => p.keyword), ...DIALECT, DEFINITION]) {
      this.ajv.addKeyword(k);
    }
    this.shipped = Object.assign({}, ...plugins.map((p) => p.builtins ?? {}));
    this.kinds = checkedKinds(plugins);
  }

  // `$ref` targets: the engine's kinds, then the definitions among catalog rows.
  readonly refsOf = (cat: { id: string; data: any }[]): Refs => ({ ...this.kinds, ...defsOf(cat) });

  readonly refsAt = async (q: Q, p: Point): Promise<Refs> => this.refsOf((await catalog(q, p)).defs);

  private readonly usesDefinitions = (schema: object) => refsIn(schema).some((r) => !(r in this.kinds));

  // `owner`: the definition the schema is, so its recursion is refused.
  treeOf(raw: object, refs: Refs, key?: string, owner?: string): Tree {
    const cached = key && this.trees.get(key);
    if (cached) {
      return cached;
    }
    const ns = nodes(raw, refs, { path: [], ptr: '', via: 'root', required: true, owner });
    const resolved = resolve(raw, refs, owner);
    refuseUnhandledPlaces(this.plugins, ns);
    const t = { resolved, nodes: ns, check: this.validatorOf(resolved) };
    if (key) {
      this.keepTree(key, t);
    }

    return t;
  }

  // Rows are validated as stored.
  private validatorOf(resolved: object) {
    const text = JSON.stringify(resolved);
    if (!this.compiled.has(text)) {
      this.compiled.set(text, this.compile(storedView(resolved)));
    }
    const check = this.compiled.get(text)!;
    if (this.compiled.size > KEPT) {
      this.dropOldestValidator();
    }

    return check;
  }

  private compile(view: object) {
    try {
      return this.ajv.compile(view);
    } catch (e) {
      throw new EngineError('invalid_data', `not a valid schema: ${(e as Error).message}`);
    }
  }

  private dropOldestValidator() {
    const [oldest, check] = this.compiled.entries().next().value!;
    this.compiled.delete(oldest);
    this.ajv.removeSchema(check.schema);
  }

  private keepTree(key: string, t: Tree) {
    this.trees.set(key, t);
    if (this.trees.size > KEPT) {
      this.trees.delete(this.trees.keys().next().value!);
    }
  }

  // The cache key: the catalog row's version and, when the schema uses definitions, theirs at the point.
  private tableOf(r: Stored, defs: Stored[]) {
    const used = this.usesDefinitions(r.data.schema) ? defs : [];
    const version = [r.version, ...used.map((d) => d.version)].join();
    const t = this.treeOf(r.data.schema, this.refsOf(used), version);
    return {
      name: r.id,
      uid: r.uid,
      raw: r.data.schema as object,
      version,
      schema: t.resolved,
      nodes: t.nodes,
      check: t.check,
    };
  }

  readonly tables = async (q: Q, p: Point) => {
    const cat = await catalog(q, p);
    return cat.tables.map((r) => this.tableOf(r, cat.defs));
  };

  async table(q: Q, p: Point, name: string) {
    const row = await tableRow(q, p, name);
    return this.tableOf(row, this.usesDefinitions(row.data.schema) ? (await catalog(q, p)).defs : []);
  }
}

export type Compiled = Awaited<ReturnType<Schemas['table']>>;

// Each kind with `check`: its arguments' validator, defaults applied.
function checkedKinds(plugins: Plugin[]): Refs {
  const args = new Ajv({ useDefaults: true, keywords: [SLOT] });
  const checked = (k: Kind) => ({
    ...k,
    check: args.compile({ type: 'object', additionalProperties: false, ...k.params }),
  });
  return Object.fromEntries(plugins.flatMap((p) => Object.entries(p.kinds ?? {})).map(([r, k]) => [r, checked(k)]));
}

// Later rows win; built-ins are definitions too.
const defsOf = (cat: { id: string; data: any }[]): Refs =>
  Object.assign({}, ...cat.filter((r) => kindOf(r.id) === 'def').map((r) => ({ [r.id]: r.data.schema })));
