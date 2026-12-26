import { createHash } from 'node:crypto';
import { SCHEMA } from '../../foundation/db/store/fragments.ts';
import { FOREVER } from '../../versioning/versions/store/versions.ts';
import { keyExpression, searchExpression, setExpression } from '../../versioning/keys/index.ts';
import type { Spec } from './entries.ts';

// DDL takes no parameters, so it is text. Every name carries its schema: a build runs outside a transaction, where
// the engine's search_path is not set.

const VER = `${SCHEMA}.ver`;

const md5 = (text: string) => createHash('md5').update(text).digest('hex');

// The spec carries each key's type, so retyping a field names a new index instead of reusing the old one.
export function indexName(tbl: string, spec: Spec): string {
  return `ix_${md5(tbl + JSON.stringify(spec))}`;
}

export function searchExpressionOf(spec: Spec): string {
  return searchExpression(spec.fields[0]?.path, spec.mode === 'values');
}

function indexedColumns(spec: Spec): string {
  if (spec.kind === 'set') {
    return `using gin (${setExpression(spec.fields[0].path, '')} jsonb_path_ops)`;
  }
  if (spec.kind === 'search') {
    return `using gin (${searchExpressionOf(spec)})`;
  }
  const keys = spec.fields.map((field) => keyExpression(field, ''));
  return `(${[...keys, 'id', `coalesce(ended, ${FOREVER})`].join(', ')})`;
}

// Partial on the table uid: one physical index serves the rows of every branch and revision of that table.
export function createIndexSql(name: string, tbl: string, spec: Spec): string {
  return `create index concurrently if not exists ${name} on ${VER} ${indexedColumns(spec)} where tbl = '${tbl}'`;
}

// A partial index gives the planner no statistics on its expressions; these do, once the next analyze fills them.
export function createStatisticsSql(spec: Spec): string[] {
  return comparedExpressions(spec).map(
    (expression) => `create statistics if not exists ${SCHEMA}.st_${md5(expression)} on (${expression}) from ${VER}`,
  );
}

function comparedExpressions(spec: Spec): string[] {
  if (spec.kind === 'set') {
    return [];
  }
  if (spec.kind === 'search') {
    return [searchExpressionOf(spec)];
  }
  return spec.fields.map((field) => keyExpression(field, ''));
}

export function dropIndexSql(name: string): string {
  return `drop index concurrently if exists ${SCHEMA}.${name}`;
}

// The invalid index a killed build leaves exists, and `create index if not exists` would keep it.
export function dropLeftoverSql(name: string): string {
  return `drop index concurrently ${SCHEMA}.${name}`;
}
