// Job states and kinds by trait as SQL literals from code: a list `('a', 'b')` (a literal: the partial index on
// unfinished jobs serves it) and an array `'{a,b}'`.
import { raw } from 'sql-template-tag';
import { KINDS, type Traits } from '../kinds.ts';
import { UNFINISHED } from '../states.ts';

const kindsWith = (has: (t: Traits) => boolean) => Object.keys(KINDS).filter((k) => has(KINDS[k]));

const list = (words: string[]) => raw(`(${words.map((k) => `'${k}'`).join(', ')})`);

export const array = (words: string[]) => raw(`'{${words}}'`);

export const STEPS = list(kindsWith((t) => t.stepped));

export const UPKEEP = list(kindsWith((t) => t.lane === 'upkeep'));

export const APART = list(kindsWith((t) => t.lane === 'apart'));

export const UPKEEP_KINDS = array(kindsWith((t) => t.lane === 'upkeep'));

export const FIXED = list(kindsWith((t) => !t.cancellable));

export const UNGUARDED = array(kindsWith((t) => !t.guarded));

export const UNLISTED = array(kindsWith((t) => !t.listed));

export const OPEN = list(UNFINISHED);
