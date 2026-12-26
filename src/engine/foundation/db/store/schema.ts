import { readFileSync } from 'node:fs';
import sql, { raw } from 'sql-template-tag';
import type { Q } from '../types.ts';
import { SCHEMA, ident } from './fragments.ts';

// Each owner's DDL, in a fixed order: a table comes after the tables it references.
const TABLES = [
  new URL('./tables.sql', import.meta.url),
  new URL('../../../versioning/branches/store/tables.sql', import.meta.url),
  new URL('../../../versioning/versions/store/tables.sql', import.meta.url),
  new URL('./schema.sql', import.meta.url),
  new URL('../../../versioning/calls/store/tables.sql', import.meta.url),
];

const DDL = TABLES.map((file) => readFileSync(file, 'utf8')).join('\n');

export const createTables = (q: Q) => q.query(sql`create schema if not exists ${ident(SCHEMA)}; ${raw(DDL)}`);

export const dropSchema = (q: Q) => q.query(sql`drop schema if exists ${ident(SCHEMA)} cascade`);
