import type { FindOptions } from '../../../foundation/types/index.ts';
import type { Point, Q } from '../../../foundation/db/index.ts';
import type { Place } from '../../../foundation/schema-model/index.ts';
import type { Compiled } from '../../tables/index.ts';
import type { Uses } from '../types.ts';

// A find at a point: what it reads with, the caller's options (`where`: the values it takes) and the page size.
export type Finding = { engine: Uses; q: Q; p: Point; options: FindOptions; limit: number };

export type Using = { table: Compiled; places: Place[] };
