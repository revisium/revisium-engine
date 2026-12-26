-- `ended` is set for the versions a branch wrote up to `upto` (the seal job, retention.ts); none: 0. Not a column of branch:
-- the seal never locks the row every writer locks.
create table sealed (branch int primary key, upto bigint not null);

-- Heavy changes run as jobs (jobs.ts): a job builds the next generation of a branch's Draft at seq = G (> the Draft
-- number `base`), invisible to the Draft until the switch sets branch.draft = G. new -> run -> sweep -> done;
-- run -> clean -> failed | cancelled; a dry job and a revert clean to done. One active job per branch.
create table job (
  id      bigint generated always as identity primary key,
  branch  int not null references branch,
  kind    text not null,                 -- the method that started it (contract/jobs.ts KINDS)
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
  retry   json);   -- while it is retried: the tries failed in a row and the last one's error (jobs.ts failJob)
create unique index on job (branch, key) where state = 'new';
create unique index on job (branch) where state in ('run', 'sweep', 'clean');
create index on job (branch, id) where state in ('new', 'run', 'sweep', 'clean', 'step');   -- unfinished: the worker's pick (jobs.ts PICK)

-- Leases (store/leases.ts): `job:<id>` an attempt at a job, `index:<name>` a builder of an index; held by `holder` until
-- `until`, renewed while it works, removed when it ends. A lapsed one (its process died) may be taken by another.
create table lease (name text primary key, holder uuid not null, until timestamptz not null);

-- Rows written below the generation of a running job: replayed into it before the switch (own = a user wrote it).
create table dirty (job bigint not null references job on delete cascade, n bigint generated always as identity,
  uid uuid not null, own boolean not null default true, primary key (job, n));
create index on dirty (job, uid);   -- a scan skips the rows waiting for replay
create function mark_dirty() returns trigger language plpgsql as $$ declare r ver := coalesce(new, old); begin
  insert into dirty (job, uid) select j.id, r.uid from job j where j.branch = r.branch and j.state = 'run' and j.seq > r.seq;
  return null;
end $$;
create trigger mark_dirty after insert or delete or update of id, data, note on ver for each row   -- not `ended`: maintenance
  when (current_setting('revisium.bulk', true) is distinct from 'on') execute function mark_dirty();

-- Physical indexes on row versions by name (data/indexes): a spec of table `tbl`, ready once built; `job` builds it.
create table idx (name text primary key, tbl uuid not null, spec jsonb not null, ready boolean not null default false, job bigint);

-- Rows of a Draft's change sets that stopped being a change (store/changesets.ts `leaveSets`): they never come back.
create table set_left (branch int not null, draft bigint not null, uid uuid not null, primary key (branch, draft, uid));
