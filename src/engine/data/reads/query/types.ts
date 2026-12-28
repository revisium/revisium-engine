import type { Sql } from 'sql-template-tag';
import type { Query } from '../../../foundation/types/types.ts';

// A sort by the id of the row of table `tbl` that the reference at `keys` holds.
export type By = { tbl: string; keys: string[]; direction: string };

// `upTo`: counted no further than upTo + 1.
export type Count = { upTo?: number };

// `count`: the number of the matching rows instead of the rows.
export type Request = Query & { by?: By; count?: Count };

// `implied`: the bounds of the index that serves the request on a big table.
export type Admitted = { query: Request; implied?: Sql };

export type Queried = { uid: string; schema: object };
