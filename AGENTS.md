# Working on @revisium/engine

## The docs are the spec
`docs/` and `docs/architecture/` describe how the engine works and what it guarantees. They are the source of truth:
- A change in behaviour starts in the docs: the page describes the new state, then the code follows.
- Code and docs change in the same commit. A change that alters a documented rule without updating the page is not
  done.
- If code and docs disagree, it is a bug: fix one of them. Never leave both.
- The API reference, `docs/API.md`, lists every public method and error code, the API rules and every limit. A new or
  changed method changes it; a new or changed cap changes its Limits table, and other pages link that table instead of
  repeating the number.

Where things are documented:
- `docs/ARCHITECTURE.md`: how the engine works, with links to one page per part in `docs/architecture/`, in this order
  (each page relies only on earlier ones): storage, revisions, schemas, writes, links, formulas, queries, jobs,
  migrations, merge, plugins, files, audit, projects. One home per rule: other pages link it.
- `docs/GUIDE.md`, `docs/GUIDE-schemas.md`, `docs/GUIDE-versions.md`: tasks with code. `docs/OVERVIEW.md`: what the
  engine is. `docs/OPERATIONS.md`: running it.
- `docs/architecture/code-map.md`, `code-map-rules.md`, `code-map-plugins.md`: the code map. Every source file is named
  there; `tools/codemap.sh` checks it.
- `docs/EXPORT.md` (packages), `docs/RETENTION.md` (retention): two parts listed in the entry page.
  `docs/architecture/plugins.md` and `owned-storage.md`: the plugin contract, internal (not a public API in 1.0).

## How the docs are written
- English, plain words, short sentences, active voice.
- The current state only: no history, no decision log, no "we chose", no references to research or experiments.
- Each part page (`docs/architecture/`, `EXPORT.md`, `RETENTION.md`): what it is in two or three sentences, then a
  diagram or an example, then the rules, then **Guarantees**, then the limits.
- Guarantees: three to seven things that always hold, worded as the tests' invariants word them.
- A rule that refuses names its refusal code, as `job_pending`.
- 100–250 lines a page; split a page that grows past that.
- Exempt from the page shape: the guide pages, the README, OVERVIEW, OPERATIONS, ARCHITECTURE and the code maps.
  The API reference (`docs/API.md`) is exempt from the page shape and the page size.
- No marketing words, no filler, no emoji. Every example compiles against the current types.

## Code
- Modules and the module gate: `.dependency-cruiser.cjs`, a standard dependency-cruiser config, checked by
  `pnpm run check:structure` (a job of `pnpm test`). It lists the groups, lowest first (the folders of `src/engine/`),
  each module (a folder `src/engine/<group>/<module>/`, or files outside the base) and the modules it may import. A
  module gets its entry, `index.ts`, in the change that refactors it. The gate refuses an import outside the importer's
  list, an import into a higher group, a cycle, an import past the entry of a module folder that has one, anything
  outside `src/` importing `src/` past the package entries (`src/index.ts`, `src/plugins/authoring.ts`), `pg` or
  `sql-template-tag` imported outside a `store/` folder (types excepted), an unresolved import, a file in no module, an
  orphan and a file no entry reaches. A new file joins a module's list in the same change. Use what dependency-cruiser,
  oxlint or TypeScript already do; write own tooling only with a written reason the built-in cannot do it.
- Known violations: `.dependency-cruiser-known-violations.json`, dependency-cruiser's own baseline (`--ignore-known`).
  The list only shrinks: a change that fixes one runs `pnpm run check:structure:shrink` (`--baseline-mode shrink-only`),
  and in CI a pull request passes the gate against its base branch's list, so a new entry cannot hide a new import.
  Never add an entry to make a new import pass. The list is keyed by file path, so a pull request that moves files
  carries the label `moves-files`: CI then checks it against its own list, and its description shows the count by rule
  before and after. The list ends empty when the refactor is done, and then the file goes.
- Lint limits: in `.oxlintrc.json` an override holds `max-lines` 200, `max-lines-per-function` 40, `max-params` 4,
  `complexity` 10 and `max-depth` 3 (blank lines and comments not counted); `*.test.ts` files have no function-length
  limit. The override's `files` list names the folders held to them; it starts empty. A module joins in the change
  that refactors it: add `src/engine/<group>/<module>/**/*.ts` to that list, and `pnpm run lint` passes with it. A
  folder never leaves the list; when every module is in it, the list becomes `src/**/*.ts`.
- No line budgets. Simplify, never compress code to fit.
- SQL: no `.query` outside a `store/` folder (oxlint `no-restricted-properties`; the plugin API's own `query` is marked
  where it is used), and an owner's SQL names only its own tables and the storage contract's (the table gate,
  `tools/sql-gate.ts`, one job per package in `pnpm test`: dependency-cruiser and oxlint do not read SQL text).
- Comments say what the code does and why, in plain words. No research ids, gate names or process words: the
  `clean` check refuses them.

## Tests
- Every behaviour change has a test that failed before it.
- Test names say what they prove. One domain per chain; ids by meaning (`missing-<thing>`, `no-such-<thing>`).
- Regression and feature tests go after the `// Regression and feature tests (counted apart)` marker.
- Run the full suite (`pnpm test`) against a PostgreSQL 17 container before a merge; see the Run section of
  `docs/architecture/code-map-plugins.md`.
- A test on a database of its own closes its engines and side pools when it ends (`afterEach`), not when its file
  ends: an engine holds up to 10 connections. With 4 lanes the suite peaks near 40 connections of the server's 100.

## Commits and releases
- Plain commit messages. No agent attribution, no `Co-Authored-By` for an agent, no "Generated with".
- Releases go through the release train only.
