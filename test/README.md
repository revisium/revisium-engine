# test

The behaviour suite. Tests here use only the package entries, never a file past them; each test file runs on its
lane's database.

- `chains/`: DSL chains per domain, each run on the engine and on the model and compared.
- `dsl/`: the chain vocabulary, the adapter to the engine's API and the runner.
- `model/`: the in-memory reference of what the engine shows, for the narrow core.
- `invariants/`: storage and audit invariants, checked after a chain has settled.
- `random/`: the random corpus: generated chains by seed and their shrinker; out of the default run.
- `scenarios/`: tests that hold the engine at a moment or reach past the API: races, crashes, leases, index builds,
  statement counts, setup, hand-edited packages.
- `harness/`: the lane databases, the engine and side connection a file uses, worker and recorder helpers.

Rules: writing tests, [AGENTS.md](../AGENTS.md#tests); running them,
[Run](../docs/architecture/code-map-plugins.md#run).
