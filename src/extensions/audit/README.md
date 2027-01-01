# src/extensions/audit

The optional audit module (`audit` from the package root): it records who did what, in tables of its own, in the
transaction of each call, at a chosen level.

- `recorder.ts`: `audit({ level, keep })`: the recorder the engine takes.
- `api.ts`, `admin.ts`: what it adds to a project handle and to the root.
- `levels.ts`, `keep.ts`: the levels and the windows a host may set.
- `recording/`: a call's facts turned into records: the op table, events and edits.
- `store/`: the owned storage `audit`: its SQL, its DDL `schema.sql` and the cut job.

Rules: [audit.md](../../../docs/architecture/audit.md), [owned-storage.md](../../../docs/architecture/owned-storage.md);
each file, [code map](../../../docs/architecture/code-map-plugins.md#layout).
