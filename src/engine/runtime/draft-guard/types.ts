import type { Scope } from '../../foundation/db/index.ts';
import type { Ctx } from '../plugin-host/index.ts';
import type { Guarded } from './guards.ts';

// oxlint-disable-next-line max-params -- the Draft (scope, branch), the operation, the change and its lock mode
export type InDraft = <T>(
  s: Scope,
  branch: string,
  op: Guarded,
  fn: (ctx: Ctx) => Promise<T>,
  exclusive?: boolean,
) => Promise<T>;
