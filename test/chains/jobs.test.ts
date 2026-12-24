// Jobs: while a Draft job runs, a commit (whole or partial), a revert and a table step are refused job_pending; a
// cancelled one leaves the Draft as before it. Paused (no worker): the job stays queued until cancelled.
import {
  cancel,
  commit,
  deleteTable,
  draft,
  job,
  jobs,
  migrate,
  nowait,
  put,
  refused,
  revert,
  rows,
  table,
} from '../dsl/actions.ts';
import { chain } from '../dsl/run.ts';
import { num, obj, str } from '../dsl/schema.ts';

chain(
  'jobs: a running migration holds commits, reverts and table steps; cancelled, it leaves the Draft as before',
  [
    table('appliances', obj({ name: str })),
    put('appliances', 'kettle', { name: 'Kettle' }),
    commit(),
    put('appliances', 'toaster', { name: 'Toaster' }),
    nowait(
      migrate([{ op: 'add', table: 'appliances', path: ['price'], schema: num, default: 0 }], { label: 'add-price' }),
    ),
    jobs('main', ['migrate']), // a job's kind names the method that started it
    refused('job_pending', undefined, commit()),
    refused('job_pending', undefined, commit({ select: [{ table: 'appliances', id: 'toaster' }] })),
    refused('job_pending', undefined, revert()),
    refused('job_pending', undefined, deleteTable('appliances')),
    cancel('add-price'),
    job('add-price', 'cancelled'),
    rows(draft(), 'appliances', { kettle: { name: 'Kettle' }, toaster: { name: 'Toaster' } }),
  ],
  { paused: true },
);
