import type { SchemaPatch } from '../../../foundation/types/types.ts';

// A JSON Patch planned against a table: values encoded, and the field references' `of` with their paths.
export type Planned = { table: string; patch: SchemaPatch[]; fields: [string, string[]][] };
