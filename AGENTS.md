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
- `docs/EXPORT.md` (packages), `docs/RETENTION.md` (retention): two parts listed in the entry page. `docs/architecture/plugins.md`: the plugin contract,
  internal (not a public API in 1.0).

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
- Layers: `api → features → jobs → store`; nothing imports upward. The deps gate checks it.
- Line budgets per area are in `budgets.json` and are checked (`pnpm run lines`). Simplify, never compress code to fit.
- Comments say what the code does and why, in plain words. No research ids, gate names or process words: the
  `clean` check refuses them.

## Tests
- Every behaviour change has a test that failed before it.
- Test names say what they prove. One domain per chain; ids by meaning (`missing-<thing>`, `no-such-<thing>`).
- Regression and feature tests go after the `// Regression and feature tests (counted apart)` marker.
- Run the full suite (`pnpm test`) against a PostgreSQL 17 container before a merge; see the Run section of
  `docs/architecture/code-map-plugins.md`.

## Commits and releases
- Plain commit messages. No agent attribution, no `Co-Authored-By` for an agent, no "Generated with".
- Releases go through the release train only.
