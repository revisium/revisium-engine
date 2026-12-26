import sql from 'sql-template-tag';
import { headOf } from './visibility.ts';

// The merges in a branch's Draft stop being whole (a full revert, a partial commit or revert): the next merge's base is
// not their point.
export const unmerged = (branch: number) =>
  sql`
    update merged set whole = false
    where branch = ${branch} and at > ${headOf(branch)}`;
