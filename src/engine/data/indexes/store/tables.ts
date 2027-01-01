import { readFileSync } from 'node:fs';

// The module's DDL, read once.
export const tables = readFileSync(new URL('./tables.sql', import.meta.url), 'utf8');
