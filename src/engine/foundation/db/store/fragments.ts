// SQL pieces chosen by code, never values, and the schema the engine's tables live in.
import sql, { raw } from 'sql-template-tag';

export const SCHEMA = 'revisium';

// An identifier or keyword chosen by code (a table alias, a column, a sort direction, a comparison): never a value.
export const ident = (name: string) => raw(name);
export const keyword = (word: string) => raw(word);
// A number from code (a lock class, a chunk size) as literal text, as the statement always had it.
export const constant = (n: number) => raw(String(n));
// A revision id as a revision number (an id that is not one: -1, no revision).
export const revNumber = (rev: string) => sql`${/^\d+$/.test(rev) ? rev : -1}::bigint`;
