import sql, { raw } from 'sql-template-tag';

export const SCHEMA = 'revisium';

// Pieces chosen by code, never values: an identifier or a keyword (a table alias, a column, a sort direction).
export const ident = (name: string) => raw(name);

export const keyword = (word: string) => raw(word);

// A number from code (a lock class, a chunk size) as literal text, as the statement always had it.
export const constant = (n: number) => raw(String(n));

// An id that is not a revision number reads as -1, no revision.
export const revNumber = (rev: string) => sql`${/^\d+$/.test(rev) ? rev : -1}::bigint`;
