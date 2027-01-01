# Revisium engine — guide: versions

Tasks with short code. Every call matches the public types (`src/engine/foundation/types/`); the full rules of each
method are in [API.md](API.md). Start with [OVERVIEW.md](OVERVIEW.md) for the model.

Guide pages: [Start, rows, queries](GUIDE.md) · [Schemas](GUIDE-schemas.md) · [Versions](GUIDE-versions.md).

On this page: [Commit and revert](#commit-and-revert) · [Branches and merge](#branches-and-merge) ·
[Compare and history](#compare-and-history) · [Export, import, apply](#export-import-apply) · [Retention](#retention) ·
[Audit](#audit)

## Commit and revert

```ts
const { version, changes } = await shop.draft('main');   // changes: the Draft differs from Head
await shop.diff(head, draft);                            // [{ table, id?, kind, renamedFrom?, modified }]
const { rev } = await shop.commit('main', { message: 'spring prices' }); // the new Revision; no_changes if nothing differs
await shop.revert('main');                               // drop the whole Draft
```

The `message` (its size: [Limits](API.md#limits)) is kept with the revision and returned by `revisions`. The committer is the call's
`actor` (`shop.with({ actor })`); the [audit module](#audit) records it.

**Part of the Draft.** A selection is a table, a row or an object field of a row:

```ts
await shop.commit('main', { select: [{ table: 'products', id: 'p1' }, { table: 'products', id: 'p2', path: ['price'] }] });
await shop.revert('main', { select: [{ table: 'categories' }] });
```

The engine widens a selection on its own only where a name or id would be held twice: on commit, a table or row that
holds a selected one's name or id in Head goes along (the result's `along` lists it); on revert, such a table goes
along ([revisions.md](architecture/revisions.md#partial-commit-and-revert)). If the result would be broken (a published row linking an
unpublished one, half a migration), it refuses with `incomplete_selection` and `subjects` lists what to add (the first
10: a commit with them can name more):

```ts
try { await shop.commit('main', { select: sel }); }
catch (e) {
  if (e instanceof EngineError && e.code === 'incomplete_selection')
    await shop.commit('main', { select: [...sel, ...e.subjects] });
  else throw e;
}
```

**Change sets**: a named selection several writers fill over time, then publish or drop as one.

```ts
await shop.createChangeSet('main', 'spring-prices');
await shop.addToChangeSet('main', 'spring-prices', [{ table: 'products', id: 'p1' }]);
await shop.changeSets('main');                                // [{ name, select, changes }]
const r2 = await shop.publishChangeSet('main', 'spring-prices', { message: 'spring' });   // = commit of its selection
await shop.dropChangeSet('main', 'old-idea', { revert: true });   // also revert its changes
```

## Branches and merge

```ts
await shop.fork('feature', head);                      // or { rev } of main
await shop.put('feature', 'products', 'p1', { /* ... */ });
await shop.commit('feature');
await shop.branches();                                  // [{ name, head, forkedFrom }]

await shop.merge('main', { branch: 'feature', at: 'head' });   // into main's Draft; then review and commit
await shop.commit('main');
```

Merge is three-way, field by field, from a base: the newest revision both sides see, or the source point of an earlier
whole merge when that is newer ([merge.md](architecture/merge.md#the-base)). Conflicts refuse the whole merge with
`merge_conflict`, `subjects` = the conflicts (the first 10). Resolve them, or take only part of the source:

```ts
await shop.merge('main', { branch: 'feature', at: 'head' }, {
  resolve: [{ table: 'products', id: 'p1', path: ['price'], take: 'theirs' }],
});
await shop.merge('main', { branch: 'feature', at: 'head' }, { select: [{ table: 'products', id: 'p9' }] });
```

## Compare and history

```ts
await shop.diff(head, draft);    // the quick summary: which rows and tables differ, unpaged
await shop.diff(head, draft, { summary: true });
// { total: { added, removed, changed }, tables: { products: { added, removed, changed, table?: 'added' | … } } }
const { items, next } = await shop.compare(head, draft, { limit: 50 });   // the review: field by field, paged
// items[i] = { table, id, kind, renamedFrom?, fields: [{ path, before?, after?, origin }], note? }
// origin: 'authored' | 'formula' | 'migration' | 'removal' | 'unknown'
const more = next ? await shop.compare(head, draft, { limit: 50, after: next }) : undefined;

await shop.history(head, 'products', { id: 'p1', fields: true, limit: 20 });   // per change; changedFields: [['price']]
await shop.history(head, 'products', { rowCounts: true });                     // the table's own changes and row counts
await shop.revisions('main', { limit: 10 });                                   // { items: [{ rev, committedAt, parent, pin? }], next? }
await shop.revision(rev);        // { rev, branch, committedAt, parent, next?, forks, message?, pin? }; another project's: not_found
await engine.revision(rev);      // the root: any project's, with `project`
await shop.get({ rev }, 'products', 'p1');                                     // the row as that revision holds it
```

## Export, import, apply

A package is one committed revision as a folder ([EXPORT.md](EXPORT.md), [API reference §15](API.md#15-export-import-apply)):

```ts
const digest = await shop.export(head, '/backups/shop-r12', { filesUrl: 'https://files.example.com' });

await engine.createProject('shop-copy');                    // import needs a project with no tables, definitions or Draft changes
const copy = await engine.project('shop-copy');
await copy.import('main', '/backups/shop-r12', digest);    // into the Draft, all or nothing
await copy.commit('main');                                  // a file the host has not fetched yet stays pending
```

`apply` brings a release into a project that already has content (schemas migrated, rows replaced or added):

```ts
const staging = await engine.project('staging');            // its Draft must have no change at all
const dry = await staging.apply('main', dir, digest, { dry: true });   // result: what would happen, an ApplyResult
const { result: report } = await staging.apply('main', dir, digest);
// report.catalog: [{ name, change, by?, ops }], report.rows: { products: { lines, added, adopted, changed, removed } }
await staging.commit('main');
```

## Retention

Nothing is removed unless the host asks or a configured policy does.

```ts
await shop.setRetention({ keepLast: 50, keepDaily: 30, keepFirst: 1 });   // the project
await shop.setRetention('off', { branch: 'archive' });                     // one branch keeps everything
await shop.pin(rev, 'launch');                                             // never squashed
await shop.squash('main', { dry: true });  // result: [{ rev, committedAt, keep: ['head' | 'pin:launch' | 'last' | ...] }]
await shop.squash('main', { before: rev }); // now, as a job; result: { removed: [rev, ...] }

await shop.deleteBranch('feature', { cascade: true });   // soft: hidden, restorable
await shop.restoreBranch('feature', { cascade: true });
await shop.deleteBranch('feature');
await shop.branches({ deleted: true });                  // [{ name, head, forkedFrom, deletedAt }]
await shop.purgeBranch('feature');                       // final

await engine.deleteProject('shop-copy');
await engine.purgeProject('shop-copy');
const keys = await engine.freed();                       // file keys no project holds: delete the bytes, then
await engine.forgetFreed(keys);
await shop.forgetRequests('2026-12-01T00:00:00Z');       // forget request ids stored before that time
```

## Audit

The audit module keeps who did what: a journal of calls, and at level `edits` who wrote each row. How it records, its
levels, the writer join and its limits: [architecture/audit.md](architecture/audit.md).

```ts
import { audit } from '@revisium/engine';

const engine = create(url, plugins, { audit: audit({ level: 'edits', keep: { edits: '90d' } }) });
await engine.init();                                    // makes the module's tables too
const shop = await engine.project('shop');              // its handles have `audit`
const ann = shop.with({ actor: { id: 'u-17' } });       // every call of this handle is by u-17
await ann.put('main', 'products', 'p1', { price: 5 });
await ann.commit('main', { message: 'winter prices' });

await shop.audit.log({ actor: 'u-17', from: '2026-12-01T00:00:00Z' });   // events, newest first
await shop.audit.log({ table: 'products', edits: true });                // + the row edits
await shop.audit.blame(head, 'products', 'p1');          // { writer: { by, op, recordedAt }, revision: { rev, by, message, partial } }
await shop.audit.history(head, 'products', 'p1', { limit: 20 });   // each version with its writer
await shop.audit.editors(draft);                         // { items: [{ by: { id: 'u-17' }, rows: 120 }], more? }

await engine.audit.setLevel('changes');                  // this engine instance only
await engine.audit.setKeep({ edits: '30d', events: '365d' });   // shared by every engine on the database
while (!(await engine.audit.cut()).done);                // run the cut now, one step at a time
await shop.audit.digests({ actor: 'u-17' });             // what the cut left: per day, branch, actor, table
await engine.audit.eraseActor('u-17');                   // { records }: the records stay and read 'erased'
```
