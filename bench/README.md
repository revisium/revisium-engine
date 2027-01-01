# Benches and the consumer check

Not tests and not counted. They measure the engine through its public API, and print numbers. Each bench runs
on `DATABASE_URL` (default the `bench` database of `PG_URL`, `postgres://postgres:engine@localhost:5480/bench`, made
if missing; most benches `reset` it). The server of docker-compose.yml runs with durability off (`fsync`,
`synchronous_commit`, `full_page_writes`): for write timings that hold in production, run a bench on a server with
the defaults.
`SIDE_URL` is for the benches' own connections when `DATABASE_URL` goes through a pooler. Run them from the repository
root, on the sources: `pnpm exec tsx --conditions=@revisium/source bench/<name>.ts`.

## The consumer check
`pnpm run consumer`: builds and packs the package, installs the tarball into a fresh project (`CONSUMER`, default a temp folder),
then typechecks and runs a small program that uses the three entries, each program on a reset database. About 15 s. It
also runs as the last step of `pnpm test`.

## The scale bench
`pnpm run bench:scale -- <mode> [N] [arg]` (`scale.ts`; the modes are listed at the top of the file). Databases are named
from `BENCH_PREFIX` (default `bench`):
- `seed N` makes `<prefix>_seed_<N>`. A run mode that finds no seed makes one first.
- `reads` runs on the seed.
- Every writing mode runs on a fresh copy, `<prefix>_run_<N>`.

Each measurement goes to stdout and as a JSON line to `OUT`. Example:

```
pnpm run bench:scale -- seed 100000      # ~35 s
pnpm run bench:scale -- migrate 100000   # add, rename, compare, revert, cast on a copy
```

## The other benches
`pnpm exec tsx --conditions=@revisium/source bench/<file>.ts …`; usage at the top of each file.

| File | What it measures |
|---|---|
| `versioning.ts`, `migration.ts`, `backlinks.ts` | Versioning, migration under load, links (backlinks), through the public API |
| `partial.ts` | Partial commit and partial revert of 10 rows or fields in a Draft of 1,000 changes |
| `formulas.ts` | putMany into formula vs plain fields; a migration that adds a formula |
| `queries.ts` | Indexed filter and sort at an old revision; search; which index each plan uses |
| `merge.ts` | Merge of K changed rows from a fork |
| `recompute.ts` | Recompute cost by number of dependants (formulas through links, backlink aggregates) |
| `history.ts` | Row and table history over 1,000 versions of one row |
| `jobs.ts` | `h2`: writers during a big migration job. `h3`: a change with M dependants |
| `puts.ts`, `put-single.ts` | Single-put cost on a catalog of 20+ tables (wall time, statement time, statement count; `BREAKDOWN`, `OPS`) |
| `apply.ts` | Export and import of N rows; apply of a 1 % release (`io`, `y1`, `y2`, `y3`), with job steps and peak memory |
| `retention.ts` | Retention sweep, squash runs, a writer during a run, commit with a policy, purge (`SCALE` shrinks it) |
| `rows.ts` | patch vs put, patchMany 500 inline vs 501 by job, concurrent patchers, count, copy |

`shared.ts` is the shared helper: `make`, the database helpers, and the `ended` invariant probe.
