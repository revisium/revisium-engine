import { readFileSync } from 'node:fs';
import sql, { raw } from 'sql-template-tag';
import type { Q } from '../types.ts';
import { SCHEMA, ident } from './fragments.ts';

const FORMAT_TABLE = readFileSync(new URL('./tables.sql', import.meta.url), 'utf8');

// The tables of modules that have no tables.sql of their own yet; they reference the owners' tables.
const UNOWNED = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');

// `owners`: each owner's DDL in a fixed order, a table after the tables it references.
export const createTables = (q: Q, owners: string[]) =>
  q.query(sql`create schema if not exists ${ident(SCHEMA)}; ${raw([FORMAT_TABLE, ...owners, UNOWNED].join('\n'))}`);

export const dropSchema = (q: Q) => q.query(sql`drop schema if exists ${ident(SCHEMA)} cascade`);
