import type { Select } from '../../../foundation/types/index.ts';
import {
  addToChangeSet,
  changeSetsOf,
  createChangeSet,
  dropChangeSet,
  publishChangeSet,
  removeFromChangeSet,
} from '../../../operations/drafts/index.ts';
import type { Scoped } from '../types.ts';

export function changeSetMethods(own: Scoped) {
  return {
    createChangeSet: (branch: string, name: string) => createChangeSet(own, branch, name),
    addToChangeSet: (branch: string, name: string, select: Select[]) => addToChangeSet(own, branch, name, select),
    removeFromChangeSet: (branch: string, name: string, select: Select[]) =>
      removeFromChangeSet(own, branch, name, select),
    changeSets: (branch: string) => changeSetsOf(own, branch),
    publishChangeSet: (branch: string, name: string, o?: { message?: string }) =>
      publishChangeSet(own, branch, name, o),
    dropChangeSet: (branch: string, name: string, o?: { revert?: boolean }) => dropChangeSet(own, branch, name, o),
  };
}
