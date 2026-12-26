# Revisium engine — guide

Tasks with short code. Every call matches the public types (`src/engine/foundation/types/types.ts`); the full rules of each
method are in [API.md](API.md). Start with [OVERVIEW.md](OVERVIEW.md) for the model.

Guide pages: [Start, rows, queries](GUIDE.md) · [Schemas](GUIDE-schemas.md) · [Versions](GUIDE-versions.md).

On this page: [Start](#start) · [Rows](#rows) · [Queries](#queries) · [Jobs](#jobs) ·
[Requests and admission](#requests-and-admission) · [Errors](#errors)

## Start

```ts
import { create, EngineError, links, tableRefs, fieldRefs, formulas, files, system, s, type At } from '@revisium/engine';

const engine = create(process.env.DATABASE_URL!, [links, tableRefs, fieldRefs, formulas, files, system], {
  admit: ({ project, op, actor }) => true,   // optional: asked before every call; false = 'forbidden'
});
await engine.init();                         // on every start: makes the engine's tables if missing, with project "default"
// await engine.reset();                     // tests only: drops every table and makes them again

await engine.createProject('shop');          // a project with branch "main"
// await engine.createProject('legacy', { root: 'master' });   // its first branch named otherwise
const shop = await engine.project('shop');   // a handle; every method below is on it

const draft: At = { branch: 'main', at: 'draft' };
const head: At = { branch: 'main', at: 'head' };

// ... on shutdown
await engine.close();                        // stops this instance's worker, closes the pool
```

`create` options: `worker` (default `true`: this instance runs jobs), `scanLimit` (versions, default in [Limits](API.md#limits): above it a
table answers only indexed queries), `admit` (the host's hook), `workerUrl` (a connection string for the worker only)
and `lease` (ms, default in [Limits](API.md#limits): how long a job stays with a worker that died). `engine` itself is also the handle of project
`default`, and has the project-level methods `createProject`, `projects`, `project`, `deleteProject`, ...

A handle has the methods of the plugins the engine was created with: here `backlinks`, `upload`, ... (their types:
`LinksApi`, `FilesApi` from `@revisium/engine`); the root also `freed`, `forgetFreed` and the root's `usage`
(`FilesAdmin`). With the `audit` option every handle has `audit` (`AuditApi`, on the root `AuditAdmin`). An engine
created without the links plugin has no `backlinks` in its type, without `audit` no `audit`. A variable's type names
them: `Engine<LinksApi & FilesApi, FilesAdmin>` (the methods of every handle, then the root's), `Project<LinksApi & FilesApi>`.

Pass `create` one literal plugin list. A choice between lists, such as `cond ? [files] : [links]`, gives the engine
the methods of both lists in its type, but only the chosen plugins run. Write two `create` calls instead, one per list.

A project's first branch (`main` unless `root` names another) is the one without a fork point: it cannot be deleted,
only the project can.

The examples below use the tables `categories` and `products` made in [GUIDE-schemas.md](GUIDE-schemas.md#schemas).

## Rows

```ts
await shop.put('main', 'categories', 'phones', { name: 'Phones' });
const phone = {
  title: 'Phone', qty: 3, price: { amount: 999, currency: 'EUR' }, total: 0,
  category: 'phones', tags: [], cover: { fileId: '' }, created: '',
};
await shop.put('main', 'products', 'p1', phone);   // total is computed, cover becomes pending, created is dropped

const row = await shop.get(draft, 'products', 'p1');  // { id, data, version, note? } or null; data.total: 2997
const page = await shop.list(draft, 'products', { limit: 100 });   // { items, next? } in id order
const more = page.next ? await shop.list(draft, 'products', { after: page.next, limit: 100 }) : undefined;

const at = (amount: number) => ({ amount, currency: 'EUR' });
await shop.putMany('main', 'products', [
  { id: 'p2', data: { ...phone, title: 'Case', qty: 2, price: at(20), tags: ['sale'] } },
  { id: 'p3', data: { ...phone, title: 'Cable', qty: 0, price: at(5) } },
  { id: 'p4', data: { ...phone, title: 'Charger', qty: 0, price: at(25) } },
  { id: 'p5', data: { ...phone, title: 'Strap', qty: 1, price: at(10) } },
]);
await shop.rename('main', 'products', 'p1', 'phone-15');   // same row, links follow
await shop.remove('main', 'products', 'p5');
```

**Concurrent editors.** Pass the `version` you read; a changed row is refused with `conflict`:

```ts
const r = (await shop.get(draft, 'products', 'p2'))!;
const { version } = await shop.put('main', 'products', 'p2', { ...(r.data as Product), qty: 5 }, { expect: r.version });
```

To create only, pass `expect: null` (also on a `putMany` row and a `batch` put): a row that exists is refused with
`exists`, so two clients cannot both create one id:

```ts
await shop.put('main', 'categories', 'tablets', { name: 'Tablets' }, { expect: null });
```

Every row write returns the version it left (`{ version, pending? }`; `putMany` one per row, `batch` one per put: no entry for a removal), so the next
write can `expect` it without a read. A write of the Draft as a whole (tables, definitions, change sets) returns its
new version, `{ draft }`, for the next `expectDraft`.

**Paging** is the same for every paged read (`list`, `query`, `search`, `compare`, `history`, `revisions`,
`backlinks`, `references`): options `{ after?, limit? }` (default 100), a page `{ items, next? }`; `next` is absent on
the last page and is the `after` of the next one. A query keeps its own `take` (page size) and `after` inside `Query`.

**Patch, many rows, copy, batch.**

```ts
await shop.patch('main', 'products', 'p2', [{ op: 'replace', path: '/qty', value: 7 }], { expect: version }); // the put's version
await shop.patchMany('main', 'products', { where: { data: { path: 'qty', equals: 0 } } },
  [{ op: 'add', path: '/tags/-', value: 'sold-out' }]);         // p3 and p4; inline up to a limit, more as a job
await shop.removeMany('main', 'products', { ids: ['p3', 'p4'] }); // result: { rows: 2 }, the rows written
await shop.copy('main', 'products', 'p2', 'p2-copy');
await shop.batch('main', [                                       // several tables, one transaction
  { table: 'categories', put: [{ id: 'tablets', data: { name: 'Tablets' } }] },
  { table: 'products', remove: [{ id: 'p2-copy' }] },
]);
await shop.patchMany('main', 'products', { where: {} }, [{ op: 'replace', path: '/qty', value: 1 }]); // every row: p2, phone-15
```

## Queries

The query language is `@revisium/prisma-pg-json` over the fields `data` (the row), `id`, and the row's times
`createdAt` and `updatedAt`. Every row read (`get`, `list`, `query`, `search`, `find`) returns those times: when the row
was first written and when its data last changed (UTC ISO text, whatever the schema declares).

```ts
const first = await shop.query(draft, 'products', {
  where: { AND: [{ data: { path: 'qty', gt: 0 } }, { data: { path: 'tags', array_contains: ['sale'] } }] },
  orderBy: { data: { path: 'price.amount', direction: 'desc' } },
  take: 20,
});                                                    // { items, next? }
const second = await shop.query(draft, 'products', { /* same where and orderBy */ take: 20, after: first.next });
const recent = await shop.query(draft, 'products', { where: { updatedAt: { gte: '2026-12-01' } }, orderBy: { createdAt: 'desc' } });

await shop.count(draft, 'products', { where: { data: { path: 'qty', equals: 0 } } });   // exact
await shop.count(draft, 'products', { upTo: 10_000 });                                  // 10,001 means "10,000+"

const { items: hits, next: cursor } = await shop.search(draft, 'phone', { tables: ['products'], limit: 20 });
```

**Host tables.** A table named `host:<name>` (e.g. `host:views`) holds the host's own data next to the user's: it is an
ordinary table (versioned, committed, merged, exported, listed by `diff`), but `tables(at)` and a `search` without
`tables` leave it out unless given `{ host: true }`:

```ts
await shop.createTable('main', 'host:views', s.table({ title: s.string() }));
await shop.tables(draft);                     // [..., no 'host:views']
await shop.tables(draft, { host: true });     // [..., 'host:views']
```

**Big tables.** Above `scanLimit` versions a table answers only queries a ready index serves; anything else is
`scan_refused`, and the message names the index to declare. Declare it in the schema (`x-indexes`, builder `.index()`)
and check its state:

```ts
await shop.patchSchema('main', 'products', [
  { op: 'add', path: '/x-indexes', value: [{ fields: [['category'], ['price', 'amount']] }, { fields: ['createdAt'] }] },
]);                                      // a row's time by its name, a data field by its path
await shop.indexes(draft, 'products');   // [{ fields, state, job, implicit? }]; the search entry: { kind: 'search', state, job }
```

## Jobs

Migrations that change rows, imports, applies, purges, and a `patchMany`, `removeMany` or formula recompute over more
rows than [Limits](API.md#limits) allows inline are jobs. Such a call returns an operation `{ job?, done, result?,
pending? }`: by default once its job has ended; with `wait: false` at once (`done: false`). `pending` names jobs the
call started on the side and does not wait for (index builds, big recomputes).

```ts
const { job: id } = await shop.migrate('main', ops, { wait: false });   // { job, done: false }
const info = await shop.job(id!);
// { job, done, kind: 'migrate', state: 'running', phase: 'scan', progress: { pass: '1 of 2', scanned, applied, dirty,
//   total, eta? }, error?, result? }   state: queued | running | done | failed | cancelled; phase: for display only
await shop.jobs('main');                     // a page of unfinished jobs, oldest first; kind = the method
await shop.jobs('main', { finished: true }); // the finished ones a branch keeps (Limits), paged by `after` / `limit`
await shop.cancelJob(id!);    // best effort, returns the job: before its switch the Draft stays as it was; after, it finishes
await shop.waitJob(id!);      // the job's info when done; throws the job's error, or 'cancelled'
```

While a job runs, reads see the old state until it switches, and row writes go on (they are replayed into the job).
An import or apply is the exception: it refuses every write to its branch's Draft with `job_pending` until it ends.
Commit, full revert, merge and table renames throw `job_pending` while the job runs. Wait for the job to end, then
retry.

## Requests and admission

```ts
const call = shop.with({ request: 'req-7f3a', actor: { id: 'ann' } });
await call.put('main', 'products', 'p1', data);   // retried with the same id: returns the first result, writes nothing

const { version } = await shop.draft('main');     // what the reviewer saw
await shop.with({ expectDraft: version }).commit('main');   // conflict if the Draft changed since
```

`request` makes a write idempotent per project; `expectDraft` refuses a Draft change when the Draft moved since that
version; `actor` (an id of bounded size, [Limits](API.md#limits)) is passed to the host's `admit` hook and to the [audit module](GUIDE-versions.md#audit).

## Errors

Every refusal is an `EngineError` with a stable `code`, one per situation, and `subjects` naming what is at fault
(the first ones, [Limits](API.md#limits): rows, tables, definitions, fields with `path`, the users of something removed); a refused call changes
nothing. Only `conflict` is worth a retry after a re-read; any other code comes back until something else changes.

```ts
try { await shop.put('main', 'products', 'p1', bad); }
catch (e) {
  if (!(e instanceof EngineError)) throw e;
  switch (e.code) {
    case 'invalid_data': /* e.subjects = [{ table, id }] */ break;
    case 'conflict':     /* expected version or stale expectDraft: re-read and retry */ break;
    case 'exists':       /* the name or id is taken */ break;
    case 'job_pending':  /* wait for the branch's job */ break;
  }
}
```

Codes: `not_found`, `conflict`, `exists`, `in_use`, `invalid_state`, `too_large`, `invalid_data`, `migration_pending`,
`upgrade_required`, `cast_failed`, `dangling_ref`, `scan_refused`, `incomplete_selection`, `merge_conflict`,
`upload_pending`, `job_pending`, `stale`, `cancelled`, `unsupported`, `data_loss`, `forbidden`, `no_changes`. A failed
job also reports `internal` for an unexpected error in `job(id).error`.
