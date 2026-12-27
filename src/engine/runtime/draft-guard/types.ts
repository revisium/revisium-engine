import type { Scope } from '../../foundation/db/index.ts';
import type { Ctx } from '../plugin-host/index.ts';
import type { Guarded } from './guards.ts';

export type InDraft = <T>(s: Scope, branch: string, op: Guarded, fn: (ctx: Ctx) => Promise<T>) => Promise<T>;
