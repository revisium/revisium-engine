import type { Sql } from 'sql-template-tag';
import type { Query } from '../../../foundation/types/index.ts';

// A sort by the id of the row of table `tbl` that the reference at `keys` holds.
export type By = { tbl: string; keys: string[]; direction: string };

// `upTo`: counted no further than upTo + 1.
export type Count = { upTo?: number };

export type Request = Query & { by?: By };

// `count`: the number of the matching rows instead of the rows.
export type Asked = { request: Request; count?: Count };

// `implied`: the bounds of the index that serves the query on a big table.
export type Admitted = Asked & { implied?: Sql };

export type Queried = { uid: string; schema: object };
