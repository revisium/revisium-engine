// `step`: a step kind past its first transaction.
export const UNFINISHED = ['new', 'run', 'sweep', 'clean', 'step'];

// A step that fails this many times fails its job, unless the job can no longer fail.
export const TRIES = 3;
