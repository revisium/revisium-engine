import type { Uses } from './types.ts';

// A checked change (`expect`) takes the Draft exclusively: nothing writes between its check and its change.
export function draftTransaction(
  { inDraft, inDraftExclusively }: Pick<Uses, 'inDraft' | 'inDraftExclusively'>,
  expect?: string,
) {
  if (expect === undefined) {
    return inDraft;
  }

  return inDraftExclusively;
}
