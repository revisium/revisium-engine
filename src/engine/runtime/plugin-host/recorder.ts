import type { CallRecorder } from '../../versioning/call-context/index.ts';
import type { Plugin } from './plugin.ts';
import type { Storage } from './storage.ts';

export interface Recorder<A extends object = object, R extends object = object> extends CallRecorder {
  storage: Storage;
  api(base: Parameters<NonNullable<Plugin['api']>>[0]): { project: A; engine: R };
}

export type AuditOf<Rec, K extends 'project' | 'engine'> = Rec extends Recorder
  ? { audit: ReturnType<Rec['api']>[K] }
  : unknown;
