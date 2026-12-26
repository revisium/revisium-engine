import type { Group } from './store/chunks.ts';

// A group's position after a chunk that returned `cursor`: the next chunk, the second pass, or (false) walked.
export function advance(g: Group, cursor: string[] | null): boolean {
  const passWalked = cursor === null;
  const secondPass = g.pass === 1;
  if (passWalked && secondPass) {
    return false;
  }
  Object.assign(g, passWalked ? { pass: 1, cursor: null } : { cursor });
  return true;
}
