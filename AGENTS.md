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
  migrations, merge, plugins, audit, projects. One home per rule: other pages link it.
- `docs/GUIDE.md`, `docs/GUIDE-schemas.md`, `docs/GUIDE-versions.md`: tasks with code. `docs/OVERVIEW.md`: what the
  engine is. `docs/OPERATIONS.md`: running it.
- `docs/architecture/code-map.md`, `code-map-rules.md`, `code-map-plugins.md`: the code map. Every source file is named
  there; `tools/check-codemap.sh` checks it.
- `README.md` in each large folder of `src/` and `test/`: what the folder is for, one line per child folder (and per
  notable root file), a link to the docs that hold its rules; no rule of its own. A shipped plugin's README is the
  exception: it is that plugin's specification (`src/extensions/plugins/files/README.md`: purpose, rules, data,
  guarantees, limits, its module tree), in the part page's shape, and the docs link it. `tools/check-codemap.sh`
  checks that a README names each child folder (but `__tests__/` and `store/`) and no folder that does not exist.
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
- Exempt from the page shape: the guide pages, the README (a plugin's README aside), OVERVIEW, OPERATIONS, ARCHITECTURE and the code maps.
  The API reference (`docs/API.md`) is exempt from the page shape and the page size.
- No marketing words, no filler, no emoji. Every example compiles against the current types.

## Code
- Modules and the module gate: `.dependency-cruiser.cjs`, a standard dependency-cruiser config, checked by
  `pnpm run check:structure` (a step of `pnpm run check`, in `pnpm test`). It lists the groups, lowest first (the folders of `src/engine/`),
  each module (a folder `src/engine/<group>/<module>/`, `src/engine/api/`, or a folder outside the base) and the modules
  it may import. Each module has its entry, `index.ts`. The gate refuses an import outside the importer's
  list, an import into a higher group, a cycle, an import past the entry of a module folder that has one, anything
  outside `src/` importing `src/` past the package entries (`src/index.ts`, `src/extensions/contract.ts`), `pg` or
  `sql-template-tag` imported outside a `store/` folder (types excepted), an unresolved import, a file in no module, an
  orphan and a file no entry reaches. A new file joins a module's list in the same change. Use what dependency-cruiser,
  oxlint or TypeScript already do; write own tooling only with a written reason the built-in cannot do it.
- The gate has no baseline: any violation fails it. Fix the import; never weaken a rule to make one pass.
- Lint limits: in `.oxlintrc.json` an override holds `max-lines` 200, `max-lines-per-function` 40, `max-params` 4,
  `complexity` 10 and `max-depth` 3 (blank lines and comments not counted); `*.test.ts` files have no function-length
  limit. The override holds all of `src/` (`src/**/*.ts`); no folder leaves it. The row methods
  of a handle (`src/engine/api/handles/methods/rows.ts`) take up to 5 parameters and the files plugin's `upload`
  (`src/extensions/plugins/files/project-files.ts`) up to 6: the public API's positional arguments.
- No line budgets. Simplify, never compress code to fit.
- SQL: no `.query` outside a `store/` folder (oxlint `no-restricted-properties`; the plugin API's own `query` is taken
  from its argument, always named `base`, which the rule allows), and an owner's SQL names only its own tables and the storage contract's (the table gate,
  `tools/sql-gate.ts`, `pnpm run check:sql`, every owner of tables: dependency-cruiser and oxlint do not read SQL text).
- Comments say what the code does and why, in plain words. No research ids, gate names or process words: the
  `check:names` check refuses them.

## Tests
- Every behaviour change has a test that failed before it.
- Test names say what they prove. One domain per chain; ids by meaning (`missing-<thing>`, `no-such-<thing>`).
- Regression and feature tests go after the `// Regression and feature tests (counted apart)` marker.
- A module's unit tests live in its `__tests__/` folder (`<module>/__tests__/<subfolder>/<name>.test.ts`); no code
  outside `__tests__/` imports them (the gate's `no-import-of-tests`).
- The suite runs on Vitest (`vitest.config.ts`): tests import `test`, `afterEach` and `afterAll` from `vitest`, and
  assert with `node:assert`. A skipped test names its condition (`{ skip: behindPooler }`).
- Run the full suite (`pnpm test`: `pnpm run check`, the suite and the consumer check) against a PostgreSQL 17
  container before a merge; see the Run section of `docs/architecture/code-map-plugins.md`. CI runs the same as
  parallel jobs: the checks with the consumer check, the suite in two shards, and the merged coverage for SonarCloud.
- The random corpus (`test/random/seed-*.test.ts`) is out of the default run and the per-push CI: `pnpm run
  test:random` runs it, and the nightly workflow (`.github/workflows/nightly.yml`) runs it every night on `next`.
- A test on a database of its own closes its engines and side pools when it ends (`afterEach`), not when its file
  ends: an engine holds up to 10 connections. With 4 lanes the suite peaks near 40 connections of the server's 100.

## Commits and releases
- Plain commit messages. No agent attribution, no `Co-Authored-By` for an agent, no "Generated with".
- Releases go through the release train only.
- The random corpus must pass on the release commit before publishing: run the nightly workflow on that commit by
  workflow_dispatch, or have last night's run green on it.
