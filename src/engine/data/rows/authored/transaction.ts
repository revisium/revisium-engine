import type { Uses } from '../types.ts';

// A checked change takes the Draft exclusively: nothing writes between its check and its change.
export function draftWrite(
  { inDraft, inDraftExclusively }: Pick<Uses, 'inDraft' | 'inDraftExclusively'>,
  exclusive: boolean,
) {
  if (exclusive) {
    return inDraftExclusively;
  }

  return inDraft;
}
