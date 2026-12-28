import type { Expect, Path, Select } from './rows.ts';
import type { Dry, Operation, Wait } from './writes.ts';

export type Repeat = { under?: number; every?: Path[] };

export type Op = ({ table: string; definition?: undefined } | { definition: string; table?: undefined }) &
  (
    | { op: 'add'; path: Path; schema: object; default?: unknown }
    | { op: 'remove'; path: Path }
    | { op: 'move'; path: Path; to: Path }
    | { op: 'cast'; path: Path; to: 'number' | 'string'; else?: unknown }
  ) & { id?: string } & Repeat;

type Bare<O> = O extends unknown ? Omit<O, 'table' | 'definition'> : never;

export type LogOp =
  | Bare<Op>
  | ({ op: 'encode'; id?: string; path: Path; target: string } & Repeat)
  | ({ op: 'decode'; id?: string; path: Path } & Repeat)
  | ({ op: 'derived'; id: string; path: Path; on: boolean; was?: unknown } & Repeat);

export type LogEntry = { g: string; ops: LogOp[]; loss?: number };

export type Cast = { cast?: 'lenient' };

export type SaveOptions = Wait & Cast & Dry & Expect & { allowLoss?: boolean };

export type MigrateResult = {
  schemas: Record<string, object>;
  ops: Op[];
  changed: number[];
  failing: Select[];
  loss?: number[];
};

export type SchemaSave = Promise<Operation<MigrateResult>>;

export type SchemaPatch = { op: 'add' | 'remove' | 'replace' | 'move'; path: string; from?: string; value?: unknown };

export type Built = { schema: object } & Expect;

export type Named = Built & { name: string };

export type SchemaInfo = { name: string; schema: object; version: string };

export type DefinitionArgs<O> = [name: string, document: object, opts?: O] | [definition: Named, opts?: O];
