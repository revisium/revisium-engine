import type { Path } from '../types/index.ts';

export type Via = 'root' | 'properties' | 'items' | 'additionalProperties' | 'oneOf' | '$defs';

export type Kid = { seg: string | null; via: Via; ptr: string; node: any; set(v: unknown): void };

// `site`: per ref passed, its use's x-id and the ref as written; `loop`: the ptr of a recursive ref's target; `use`: a
// kind's use as written.
export type Node = {
  schema: any;
  path: Path | null;
  ptr: string;
  owner?: string;
  site?: string[];
  parent?: Node;
  via: Via;
  required: boolean;
  loop?: string;
  use?: any;
};

export type Position = Omit<Node, 'schema'>;

export type Refs = Record<string, object>;

// `key`: the target's identity on a walk; `doc` and `owner`: the document a local ref inside it resolves in, and its name.
export type Target = { key: string; schema: any; doc: any; owner?: string; ptr: string; kind?: boolean };

export type Field = { path: string; keys: Path; value: unknown; schema: object };
