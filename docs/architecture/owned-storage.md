# Owned storage — the internal contract

**Part of the engine's internal plugin contract, not a public API in 1.0.** A plugin or the audit module may own
tables in the engine's schema: `storage` in the plugin, or the recorder's `storage`. `init` makes and upgrades them,
and the owner's SQL runs in the engine's own transactions, from the owner's `store/` folder. This page also holds the
recorder, the contract the audit module implements.

Back to [Plugins](plugins.md), the contract this extends. Code: `src/engine/runtime/plugin-host/storage.ts` (the
storage type), `plugin-host/recorder.ts` (the recorder), `plugin-host/owners/` (what the engine does with owners), `call-context/facts.ts` (the facts a recorder takes).
Users of the shipped owners start with [the files plugin](../../src/extensions/plugins/files/README.md) and [audit.md](audit.md).

## Example: the files plugin's storage

The files plugin owns tables named `files_…`. Its storage, as `src/extensions/plugins/files/files-storage.ts` declares
it, shortened:

```ts
export class FilesStorage implements Storage<FilesStore, FilesAdmin> {
  readonly name = 'files';
  readonly format = 1;
  readonly ddl = readFileSync(new URL('./store/schema.sql', import.meta.url), 'utf8');

  open(q: Q, point?: Point): FilesStore {
    return new FilesStore(q, point);
  }

  switched(q: Q, job: Job): Promise<void> {
    return new HeldKeys(q).promote(job.id);
  }

  async purged(q: Q, gone: { project?: number }): Promise<void> {
    if (gone.project !== undefined) {
      await new HeldKeys(q).releaseProject(gone.project);
    }
  }

  admin(base: Outside): FilesAdmin {
    return new RootFiles(base, this);
  }
}
```

`init` runs `ddl` and stamps `files` at format 1. A hook reaches the store with `ctx.own(this.storage)`; the root
handle gets `freed`, `forgetFreed` and `usage`, the methods of `RootFiles`.

## The storage contract

A sketch, not compilable code: parameter types are left out. The exact type is in
`src/engine/runtime/plugin-host/storage.ts`.

```ts
type Storage<S> = {
  name: string;                       // its stamp in table `format`, the prefix of every table it owns
  format: number;                     // the format its code reads and writes
  ddl: string;                        // its tables and indexes at `format`
  upgrades?: Record<number, string>;  // n → n + 1: SQL run on a database stamped n
  open(q, p?): S;                     // its typed store over the transaction's client
  jobs?: Record<string, (c, job) => Promise<boolean>>;   // upkeep steps (job kind `owner`): true = done
  admin?(base): object;               // its methods on the root handle only
  reset?(): void; switched?(q, job); cleaned?(q, job); purged?(q, gone);   // lifecycle, below
};
```

## Rules

- **The table gate.** An owner's SQL names only its own tables and the core tables of the storage contract: `project`,
  `branch`, `lineage`, `rev`, `ver`, `job`. The table gate (`tools/sql-gate.ts`) checks it. A core format change to
  one of those is a step for every owner.
- **Stamps and upgrades.** `init` checks every owner's stamp first; any refusal means nothing runs. Then, per owner, it
  runs `ddl` (no stamp) or `upgrades` from the stamp (a lower one), and raises the stamp, all in one transaction. A
  stamp above `format`, a missing step, tables of an owner the engine was created without, or two owners of one name
  are `unsupported`. The check at first use: [projects.md](projects.md#the-format-check-at-first-use).
- **Lifecycle.** `switched` and `cleaned` run in the transaction of a job's switch or cleanup, `purged` in a purge's
  last step, `reset` after the test reset.
- **Upkeep.** Upkeep steps run as keyed jobs of kind `owner`, keyed `<owner>-<step>`, one call per transaction until a
  step returns true. A step of an owner the engine lacks fails and is retried like any step error.
- **Outside any point.** `query` runs in one read snapshot and takes no request id; `call` is a write transaction, and
  a request id replays it.
- **Root methods.** `admin(base)` returns methods for the root handle only; the plugin's second type names them
  (`Plugin<FilesApi, FilesAdmin>`). A root method wins over an every-handle method of the same name, in the type too
  (the root's `usage`). Methods for every handle: [plugins.md](plugins.md#root-methods).

## The recorder

`create(url, plugins, { audit })` takes a `Recorder`: `{ storage, takes(kind), record(q, call, facts, queue), api(base) }`.
- Its `storage` is owned like a plugin's: the rules above apply to it.
- The engine notes facts of the kinds `takes` accepts and hands them to `record` before each write transaction commits.
- `api` gets the same `base` as a plugin's `api` and returns `{ project, engine }`: the `audit` member of every
  project handle and the root's own (its admin methods included), typed by `Recorder<AuditApi, AuditAdmin>`.

Facts and the flush rule: [audit.md](audit.md#facts-and-where-each-is-noted).

## Guarantees

- `init` makes and stamps every owner; a second `init` and a second engine change nothing.
- An upgrade runs each step once, in order; a failing step rolls back every owner, stamps too.
- A higher stamp, a missing step, an unknown owner, an earlier engine format are refused before anything runs; shared
  names fail `create`.
- An owner's upkeep step queued twice while it is new is queued once.

## Limits

- Not a public API in 1.0: no storage or recorder of one's own.
- An owner's SQL names only its own tables and the core tables listed above.
