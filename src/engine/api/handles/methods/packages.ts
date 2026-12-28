import type { ApplyOptions, At, Wait } from '../../../foundation/types/index.ts';
import { exported, packaged } from '../../../operations/packages/index.ts';
import type { Scoped } from '../types.ts';

export function packageMethods(own: Scoped) {
  return {
    export: (at: At, dir: string, o?: { filesUrl?: string }) => exported(own, at, dir, o),
    import: (branch: string, dir: string, digest: string, o: Wait = {}) =>
      packaged(own, branch, { dir, digest, exact: true }, o),
    apply: (branch: string, dir: string, digest: string, { wait, ...o }: ApplyOptions = {}) =>
      packaged(own, branch, { ...o, dir, digest }, { wait }),
  };
}
