import type { Uses } from '../types.ts';

// A change that checks a version (a string `expect`) takes the Draft exclusively: nothing writes between its check and
// its change. A create-only check (`expect: null`) stays under the shared lock.
export function draftWrite(
  { inDraft, inDraftExclusively }: Pick<Uses, 'inDraft' | 'inDraftExclusively'>,
  exclusive: boolean,
) {
  if (exclusive) {
    return inDraftExclusively;
  }

  return inDraft;
}
