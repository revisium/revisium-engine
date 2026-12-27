-- Heavy changes run as jobs: a job builds the next generation of a branch's Draft at seq = G (> the Draft
-- number `base`), invisible to the Draft until the switch sets branch.draft = G. new -> run -> sweep -> done;
-- run -> clean -> failed | cancelled; a dry job and a revert clean to done. One active job per branch.
create table job (
  id      bigint generated always as identity primary key,
  branch  int not null references branch,
  kind    text not null,                 -- the method that started it (kinds.ts KINDS)
  key     text,                          -- jobs with one key coalesce while new
  queued  timestamptz not null default now(),   -- first enqueue: bounds how long a keyed job is held back
  args    jsonb not null default '{}',
  dry     boolean not null default false,
  state   text not null default 'new',
  base    bigint, seq bigint,            -- the Draft number at start, the generation G; clean: rows in (base, seq]
  tables  uuid[] not null default '{}',  -- tables it rewrites or leaves stale
  plan    json, pass int not null default 0, cursor text,     -- json, not jsonb: keys keep their order
  scanned bigint not null default 0, applied bigint not null default 0,
  total   bigint not null default 0, started timestamptz,   -- rows it expects to read (an estimate); its first step
  tries   int not null default 0, retry_at timestamptz not null default now(), error json,
  retry   json);   -- while it is retried: the tries failed in a row and the last one's error (store/worker.ts failJob)
create unique index on job (branch, key) where state = 'new';
create unique index on job (branch) where state in ('run', 'sweep', 'clean');
create index on job (branch, id) where state in ('new', 'run', 'sweep', 'clean', 'step');   -- unfinished: the worker's pick (store/worker.ts)

-- Leases (store/leases.ts): `job:<id>` an attempt at a job, `index:<name>` a builder of an index; held by `holder` until
-- `until`, renewed while it works, removed when it ends. A lapsed one (its process died) may be taken by another.
create table lease (name text primary key, holder uuid not null, until timestamptz not null);
