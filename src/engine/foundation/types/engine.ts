import type { Call } from './calls.ts';
import type { ProjectBase, Project } from './project.ts';
import type { NewProject, ProjectInfo, RevisionInfo } from './revisions.ts';
import type { Operation, Pending, Wait } from './writes.ts';

type Rooted<A, R> = Omit<A, keyof R> & R;

export type Admin<A = unknown, R = unknown> = AdminBase<A, R> & Rooted<A, R>;

export interface AdminBase<A = unknown, R = unknown> extends Omit<ProjectBase<A>, 'with'> {
  with(call: Call): Admin<A, R>;
  createProject(name: string, opts?: NewProject): Promise<ProjectInfo & Pending>;
  projects(opts?: { deleted?: boolean }): Promise<ProjectInfo[]>;
  revision(rev: string): Promise<RevisionInfo & { project: string }>;
  project(name: string): Promise<Project<A>>;
  deleteProject(name: string): Promise<void>;
  restoreProject(name: string): Promise<ProjectInfo>;
  purgeProject(name: string, opts?: Wait): Promise<Operation>;
}

// `timeout` (ms): how long close() waits for a running index build before it cancels it.
export type CloseOptions = { timeout?: number };

export type Engine<A = unknown, R = unknown> = EngineBase<A, R> & Rooted<A, R>;

export interface EngineBase<A = unknown, R = unknown> extends AdminBase<A, R> {
  init(): Promise<void>;
  reset(): Promise<void>;
  close(opts?: CloseOptions): Promise<void>;
}

export interface Plugin {
  keyword: string;
  builtins?: Record<string, object>;
}
