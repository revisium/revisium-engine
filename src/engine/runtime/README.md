# src/engine/runtime

What runs work: background jobs and the generation they build, the plugin contract and the Draft states that admit or
refuse an operation. It imports no feature: the composition root hands it the handler of each job kind.

- `jobs/`: the job mechanism: the queue, the worker, leases and retries, the steps, the jobs API.
- `generations/`: generation G above the Draft while users write: its passes, the replay of rows
  written meanwhile, the switch, the sweep, the clean-up.
- `plugin-host/`: the plugin contract and the storage that plugins and modules own.
- `draft-states/`: which operation a Draft state admits, checked after the branch lock.

Rules: [jobs.md](../../../docs/architecture/jobs.md), [plugins.md](../../../docs/architecture/plugins.md),
[owned-storage.md](../../../docs/architecture/owned-storage.md); each file,
[code map](../../../docs/architecture/code-map.md#layout-of-the-base).
