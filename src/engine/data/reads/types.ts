import type pg from 'pg';
import type { Scope } from '../../foundation/db/index.ts';
import type { CtxOf, Plugin } from '../../runtime/plugin-host/index.ts';
import type { Edges } from '../refs/index.ts';
import type { Schemas } from '../tables/index.ts';

export type Uses = { db: pg.Pool; plugins: Plugin[]; schemas: Schemas; edges: Edges; ctxOf: CtxOf; scanLimit: number };

export type Handle = { engine: Uses; s: Scope };
