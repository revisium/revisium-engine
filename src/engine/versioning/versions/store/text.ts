// Visibility as SQL text, for SQL composed as text (operations/migrations transform): the reader's branch and revision
// are given as text (a column or a parameter reference).
import { raw } from 'sql-template-tag';
import { visibleAt } from './visibility.ts';

// A SQL string literal.
export const lit = (s: string) => `'${s.replaceAll("'", "''")}'`;

export const seen = (v: string, branch: string, rev: string) =>
  visibleAt(v, { branch: raw(branch), rev: raw(rev) }).text;
