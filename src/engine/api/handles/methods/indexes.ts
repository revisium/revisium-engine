import type { At, Path } from '../../../foundation/types/index.ts';
import { ensureIndex, indexesOf } from '../../../data/indexes/index.ts';
import type { Scoped } from '../types.ts';

export function indexMethods({ engine: core, s }: Scoped) {
  return {
    ensureIndex: async (name: string, path: Path, kind: 'sort' | 'search' = 'sort') => {
      await ensureIndex(core, s, { table: name, path, kind });
      return { done: true };
    },
    indexes: (at: At, name: string) => indexesOf(core, s, at, name),
  };
}
