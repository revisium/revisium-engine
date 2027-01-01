import { readFileSync } from 'node:fs';
import type { Q, Storage } from '../../contract.ts';
import { openAudit, type AuditStore } from './open-store.ts';
import { cutOnce } from '../keep.ts';
import type { Keep } from './cut.ts';

export type AuditStorage = Storage<AuditStore>;

export function auditStorage(erased: WeakMap<Q, number>, fallback: Keep): AuditStorage {
  return {
    name: 'audit',
    format: 1,
    ddl: readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'),
    open: (q, p) => openAudit(q, p, erased),
    jobs: { cut: (c) => cutOnce(openAudit(c, undefined, erased), fallback) },
  };
}
