// A test plugin whose built-in documents change shape between two releases, so an upgrade has built-ins to migrate:
// release 2 adds a member to each, `votes` to `builtin:Rating` and `points` to `builtin:Badge`.
import type { Plugin } from '@revisium/engine';

export type Release = 1 | 2;

const builtin = (id: string, first: string, added: string, release: Release) => ({
  'x-definition': { version: release },
  'x-id': id,
  type: 'object',
  additionalProperties: false,
  required: release > 1 ? [first, added] : [first],
  properties: {
    [first]: { type: 'integer', default: 0, 'x-id': `${id}.${first}` },
    ...(release > 1 && { [added]: { type: 'integer', default: 0, 'x-id': `${id}.${added}` } }),
  },
});

export const ratings = (release: Release): Plugin => ({
  keyword: 'x-rating',
  builtins: {
    'builtin:Rating': builtin('rating', 'stars', 'votes', release),
    'builtin:Badge': builtin('badge', 'level', 'points', release),
  },
});
