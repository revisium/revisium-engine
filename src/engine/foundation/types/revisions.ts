import type { Select } from './rows.ts';
import type { Named } from './schemas.ts';
import type { Dry, Wait } from './writes.ts';

export type Revision = {
  rev: string;
  committedAt: string;
  parent: string | null;
  pin?: string;
  message?: string;
  along?: Select[];
};

export type RevisionInfo = Revision & { branch: string; next?: string; forks: string[] };

export type BranchInfo = { name: string; head: string | null; forkedFrom: string | null; deletedAt?: string };

export type ProjectInfo = { name: string; deletedAt?: string };

export type Seed = { definitions?: Named[]; tables?: Record<string, object> };

export type NewProject = Seed & { root?: string };

export type Retention = {
  keepLast?: number;
  keepFirst?: number;
  keepWithin?: string;
  keepHourly?: number;
  keepDaily?: number;
  keepWeekly?: number;
  keepMonthly?: number;
  keepYearly?: number;
};

export type Retained = { rev: string; committedAt: string; keep: string[] };

export type SquashOptions = Wait & Dry & { policy?: Retention; before?: string };

export type SquashResult = { removed: string[] };
