import { readFileSync } from 'node:fs';
import type { Q, Storage } from '../plugins/authoring.ts';
import { cutOnce } from './keep.ts';
import { openAudit, type AuditStore } from './open.ts';
import type { Keep } from './store/cut.ts';

export type AuditStorage = Storage<AuditStore>;

export function auditStorage(erased: WeakMap<Q, number>, fallback: Keep): AuditStorage {
  return {
    name: 'audit',
    format: 1,
    ddl: readFileSync(new URL('./store/schema.sql', import.meta.url), 'utf8'),
    open: (q, p) => openAudit(q, p, erased),
    jobs: { cut: (c) => cutOnce(openAudit(c, undefined, erased), fallback) },
  };
}
