// Projects: a project's jobs, tables, request ids and handles are its own. A job id of another project is not_found to
// cancel and to read; a table only another project has cannot take an index; forgetRequests forgets this project's
// ids only; a handle taken before its project was deleted reads not_found. Every chain runs in its own projects (the
// runner's isolation check); the cross-project cases are here.
import {
  as,
  cancel,
  deleteProject,
  draft,
  ensureIndex,
  forgetRequests,
  job,
  migrate,
  nowait,
  open,
  project,
  projects,
  put,
  refused,
  restoreProject,
  see,
  settle,
  table,
  tables,
} from '../dsl/actions.ts';
import { chain } from '../dsl/run.ts';
import { obj, str } from '../dsl/schema.ts';

// Paused (no worker): the migration's job stays queued while the neighbour tries it.
chain(
  "projects: a job belongs to one project; the neighbour's cancel and read are not_found",
  [
    project('bakery'),
    table('cakes', obj({ name: str })),
    put('cakes', 'cheesecake', { name: 'Cheesecake' }),
    nowait(migrate([{ op: 'add', table: 'cakes', path: ['price'], schema: str, default: '' }], { label: 'add-price' })),
    project('florist'),
    refused('not_found', undefined, cancel('add-price')),
    refused('not_found', undefined, job('add-price')),
    open('bakery'),
    job('add-price', 'queued'),
    cancel('add-price'),
    job('add-price', 'cancelled'),
    settle(),
  ],
  { paused: true },
);

chain(
  "projects: no index on a table only the neighbour has; forgetRequests is per project; a deleted project's handle is not_found",
  [
    project('bakery'),
    table('cakes', obj({ name: str })),
    as({ request: 'add-cheesecake' }, put('cakes', 'cheesecake', { name: 'Cheesecake' })),
    project('florist'),
    refused('not_found', undefined, ensureIndex('cakes', ['name'])),
    forgetRequests(),
    open('bakery'),
    put('cakes', 'cheesecake', { name: 'Cheesecake with berries' }),
    as({ request: 'add-cheesecake' }, put('cakes', 'cheesecake', { name: 'Cheesecake' })),
    see(draft(), 'cakes', 'cheesecake', { name: 'Cheesecake with berries' }),
    deleteProject('bakery'),
    refused('not_found', undefined, tables(draft())),
    projects(['florist', 'p']),
    restoreProject('bakery'),
    open('bakery'),
    see(draft(), 'cakes', 'cheesecake', { name: 'Cheesecake with berries' }),
  ],
);

// Regression and feature tests (counted apart): a deleted project's handle, to the end of the file. The calls that name
// no branch or revision check the project itself.
import { branches, setRetention, usage } from '../dsl/actions.ts';
chain(
  "projects: a deleted project's handle refuses forgetRequests, the project's policy, the branch list and file usage",
  [
    project('bakery'),
    table('cakes', obj({ name: str })),
    deleteProject('bakery'),
    refused('not_found', undefined, forgetRequests()),
    refused('not_found', undefined, setRetention({ keepLast: 3 })),
    refused('not_found', undefined, branches()),
    refused('not_found', undefined, usage(['bakery'])),
    restoreProject('bakery'),
    open('bakery'),
    setRetention({ keepLast: 3 }),
    forgetRequests(),
    branches(['main']),
  ],
);
