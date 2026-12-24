// A worker process for the crash proofs: an engine with a 2 s job lease that runs jobs until it is killed.
import create from '@revisium/engine';
import { DB, PLUGINS } from './db.ts';

create(DB, PLUGINS, { lease: 2000 });
await new Promise(() => {});
