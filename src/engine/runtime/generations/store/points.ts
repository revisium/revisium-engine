// A job's generation G above the Draft number D (its `base`) of a branch.
export type Gen = { id: string; branch: number; base: string; seq: string | null };

export type Paged = Gen & { cursor: string | null };

export const atD = (job: Gen) => ({ branch: job.branch, rev: job.base });

export const atG = (job: Gen) => ({ branch: job.branch, rev: job.seq });
