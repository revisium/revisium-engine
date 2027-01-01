# src/engine/operations

Operations over a whole Draft or branch, each built from the groups below.

- `migrations/`: schema change: what a save changes, the migration job, the jsonb transform.
- `changes/`: what differs between two points: diff, compare, history.
- `packages/`: export of a revision as a package; import and apply of one into a Draft.
- `partial/`: partial commit and revert of a selection; change sets.
- `merge/`: merge and cherry-pick: the plan, then ordinary Draft writes.
- `retention/`: seal, squash, sweep, purge, project and branch deletion.
- `drafts/`: fork, full commit and revert, composed from the parts above.

Rules: [revisions.md](../../../docs/architecture/revisions.md),
[migrations.md](../../../docs/architecture/migrations.md), [merge.md](../../../docs/architecture/merge.md),
[EXPORT.md](../../../docs/EXPORT.md), [RETENTION.md](../../../docs/RETENTION.md);
each file, [code map](../../../docs/architecture/code-map.md#layout-of-the-base).
