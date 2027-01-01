# src/engine/api

The composition root: it builds the parts of an engine, registers the job kinds and gives the handles a host calls.
Nothing in the base imports it.

- `index.ts`: the entry; it only re-exports.
- `create.ts`: `create`: the pools, the parts, one worker, the root handle.
- `job-kinds.ts`: the job kinds and the handler of each.
- `lifecycle.ts`: `init`, `reset`, `close`.
- `compose/`: the parts of an engine and the contexts a call runs in: the hooks in order, the write path, a context at
  a point or in a Draft.
- `handles/`: the project handle and the root's methods; one file per group of public methods.

Rules: every public method, [API.md](../../../docs/API.md); each file,
[code map](../../../docs/architecture/code-map.md#layout-of-the-base).
