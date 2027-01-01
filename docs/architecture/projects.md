# Projects and isolation

A project is one name space: its branches, tables, definitions, jobs and request ids are never seen from another
project. Every project lives in the same PostgreSQL tables; the engine keeps them apart by resolving every name and id
inside the project of the handle. The host decides who may make each call through its `admit` hook, and request ids
make a retried call safe.

Back to [How the engine works](../ARCHITECTURE.md). How rows reach a project through its branches:
[storage.md](storage.md#visibility). Forks: [revisions.md](revisions.md#fork). Methods and refusals:
[API reference §2](../API.md#2-engine-and-projects), [§16](../API.md#16-retention) and
[§17](../API.md#17-requests-and-admission).

## Example: two projects, a hook and a retry

```ts
import { create } from '@revisium/engine';

const engine = create(process.env.DATABASE_URL!, [], {
  admit: ({ project, op, actor }) => !(project === 'shop' && op === 'deleteTable' && actor?.id !== 'admin'),
});
await engine.init(); // makes project 'default' with branch 'main'
await engine.createProject('shop');
await engine.createProject('legacy', { root: 'master' });
const shop = await engine.project('shop');
const legacy = await engine.project('legacy');

await shop.createTable('main', 'products', {
  type: 'object', additionalProperties: false, required: ['price'],
  properties: { price: { type: 'number' } },
});
await shop.createTable('main', 'host:views', { type: 'object', additionalProperties: true });
const r = await shop.commit('main');
await shop.tables({ rev: r.rev });                 // ['products']
await shop.tables({ rev: r.rev }, { host: true }); // ['host:views', 'products']
await legacy.get({ rev: r.rev }, 'products', 'x'); // refused: not_found, the revision is shop's
(await engine.revision(r.rev)).project;            // 'shop': the root looks in every project
await shop.with({ actor: { id: 'ann' } }).deleteTable('main', 'products'); // refused: forbidden

const call = shop.with({ request: 'req-1' });
const first = await call.put('main', 'products', 'lamp', { price: 20 });
await shop.put('main', 'products', 'lamp', { price: 30 });
const again = await call.put('main', 'products', 'lamp', { price: 20 }); // writes nothing
again.version === first.version;                   // true; the Draft still holds { price: 30 }
await call.put('main', 'products', 'desk', { price: 1 }); // refused: conflict, req-1 was another call

await engine.deleteProject('legacy');
await legacy.tables({ branch: 'master', at: 'head' }); // refused: not_found
await engine.createProject('legacy');                  // refused: exists, the name is taken until purge
await engine.restoreProject('legacy');
```

## Isolation

- Every branch name, revision id and job id a project handle is given resolves inside its project. Another project's
  revision or job answers `not_found`, as one that does not exist.
- Rows carry no project. A project reaches its rows only through its branches and their lineage, so no read of one
  project can see another's versions.
- A project's tables, definitions and rows have uids of their own. A package imported into another project gets new
  identities there.
- Request ids are per project; the root handle's calls are project `default`'s. `forgetRequests` acts on one project.
- Declared indexes are physical per table, so a table one project has gives another project no index.
- Shared by every project: the revision number sequence, the job queue and workers, the format stamps. The files
  plugin shares file keys across projects (two projects can hold one key only with the same hash and size:
  [the files plugin](../../src/extensions/plugins/files/README.md#rules)). The audit journal is per project; only the root reads another project's, by number.
- The root handle is also the handle of `default`. Only the root has `createProject`, `project`, `projects`, the
  project lifecycle, `revision(rev)` across projects, and the root methods of plugins and the audit module.

## Lifecycle of a project

- **Create.** `createProject(name, { root?, definitions?, tables? })`, in one transaction: the project, its first
  branch, and a first revision that holds the plugins' built-ins. The seed is written into the Draft, definitions
  first, uncommitted. A refused seed entry leaves no project. A taken name is `exists`.
- **The first branch** is named by `root`, `main` by default; `master` suits a project imported from a system that uses
  it. It is the branch without a fork point, whatever its name: only a project delete removes it.
- **Delete.** `deleteProject(name)` is soft: the project and every handle of it answer `not_found`, and its live
  branches are deleted with it. The calls that name no branch answer so too: `branches`, `forgetRequests`, the
  project's `setRetention`, and a plugin's or the audit module's methods on the handle (`usage`, `audit.log`). Its name
  stays taken until purge. `default` cannot be deleted (`invalid_state`). A replay of a stored request is the
  exception: [request ids and replay](#request-ids-and-replay).
- **Restore.** `restoreProject(name)` brings back the project and the branches that were live when it was deleted.
- **Purge.** `purgeProject(name)` takes a deleted project only (`invalid_state` otherwise). It runs as a job of its
  first branch: every branch and all it wrote, its jobs, its request ids, the records of owners of tables (the files
  plugin releases its holds), and the project row. The job removes itself at the end; a waited call returns then. An
  old handle's calls are then `not_found`, also under a request id.

## Lifecycle of a branch

- **Fork** makes a branch at a revision: [revisions.md](revisions.md#fork).
- **Delete.** `deleteBranch(branch, { cascade? })` hides the branch from every read and write by its name and by any of
  its revision ids, from `branches()` and its jobs from `jobs`. Refused for the first branch (`invalid_state`: delete
  the project), while a live branch descends from it (`in_use`, unless `cascade` deletes them too), and while one of
  them has an unfinished job (`job_pending`). Its name stays taken until purge.
- **Restore.** `restoreBranch(branch, { cascade? })` brings it back as it was, Draft edits and pins included.
  `cascade` restores the branches deleted in the same act. Refused under a deleted ancestor (`invalid_state`).
- **Purge.** `purgeBranch(branch, { cascade? })` takes a deleted branch only. A job removes its versions, revisions,
  jobs, merge records and the physical index of a table only it had. Refused with branches below it and no `cascade`
  (`in_use`), while one of them has an unfinished job (`job_pending`; a queued policy run does not count), and while a
  stored request names one of their jobs (`invalid_state`: `forgetRequests` first).
- A soft-deleted branch still holds the revision it was forked at, for squash: [RETENTION.md](../RETENTION.md).

## The admit hook

`create(url, plugins, { admit })` takes `admit({ project, op, args, actor })`, returning a boolean or a promise of one.

- It is asked once before every call of every handle, reads included. `op` is the method name (`put`, `upload`,
  `createProject`); a member's methods are named `<member>.<name>` (`audit.log`). Calls the engine makes inside a call
  are not asked again.
- `false` refuses the call with `forbidden` before anything is read or written. No hook: every call is allowed.
- `actor` comes from `with({ actor })`: an id of 1–128 UTF-8 bytes, else every call of that handle is `invalid_data`,
  before the hook. The engine passes the actor to the hook and the audit module and stores it nowhere else.
- `init`, `reset` and `close` are the host's own and are not asked.

## Request ids and replay

`with({ request })` binds an idempotency key, chosen by the client, to every call of the handle.

- The call's first write transaction claims `(project, id)`. The call's effect and its result are stored together,
  when that transaction commits. A refused attempt stores nothing.
- A retry with the same id and the same call (the method and its arguments, `wait` left out) returns the stored result
  and does nothing, from any handle of the project. A retry while the first attempt still runs waits for it.
- A replay returns the stored result and changes nothing, also after its branch or project was deleted: the claim
  comes before the call looks up the branch or the project. A project's purge removes its request ids.
- A call that starts a job stores the job's id, so a retry returns, or waits for, the same job. A failed job's
  refusal is thrown again.
- The same id for another call is `conflict`. A request id on a call that writes nothing (a read, `waitJob`) is
  `unsupported`, and so is a second write transaction under one id.
- Ids are kept until `forgetRequests(before)`; then a retry is a new call.
- `with({ expectDraft })`, the check that the Draft has not moved, is described with the writes:
  [writes.md](writes.md).

## `host:` tables

A table whose name starts with `host:` is an ordinary table of the project, versioned, committed and exported like any
other. `tables(at)` and a `search` without `tables` leave it out unless asked with `{ host: true }`. It suits the host's
own data, such as saved views, kept beside the content.

## The format check at first use

- `init` runs under a setup lock. On an empty schema it makes the engine's tables and project `default`; on tables in
  this engine's format it keeps them. Tables in another engine format, or without a stamp, are `unsupported` and stay
  as they are. Then it makes or upgrades the tables of each owner: [owned-storage.md](owned-storage.md#rules).
- Before its first call and its worker's first job, an engine compares the stamps in the database with its own set:
  the engine format and one stamp per owner it was created with, none more. A difference refuses every call with
  `unsupported` and keeps the worker from taking jobs, until `init` runs. An engine with the audit module on a database
  without its tables, or one without the module on a database that has them, is refused so.
- A passed check is kept for the engine's life; `init` and `reset` clear it.

## Guarantees

- A job belongs to one project: the neighbour's cancel and read are `not_found`.
- `forgetRequests` is per project; every call of a deleted project's handle is `not_found`, except a replay of a
  stored request, which returns the stored result and changes nothing.
- One effect per request id and project: the same call again returns its first result.
- The host refuses a call, root methods included, before it reads or writes anything.
- A deleted branch answers `not_found` to every call by its name or its revisions; restored, it is as it was.
- An engine whose formats differ refuses every call and takes no job.

## Limits

- Isolation is the engine's: all projects share the tables of one PostgreSQL schema, with no row-level security.
  Database access gives access to every project.
- The revision number sequence is shared, so a project's revision numbers are not consecutive.
- Names stay taken until purge, for projects and branches alike.
- Request ids are kept until the host forgets them; nothing forgets them by age.
- A purge cannot be undone or cancelled.
