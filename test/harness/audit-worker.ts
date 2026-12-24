// Regression and feature tests (counted apart): the whole file. A worker process for audit-crash: an engine with the
// audit module at level `edits` and a 2 s job lease that runs jobs until it is killed.
import create, { audit } from '@revisium/engine';
import { DB, PLUGINS } from './db.ts';

create(DB, PLUGINS, { lease: 2000, audit: audit({ level: 'edits' }) });
await new Promise(() => {});
