-- The storage format of these tables (owner `engine`, store/tx.ts FORMAT) and of each owner's (contract/storage.ts).
create table format (owner text primary key, version int not null);

-- Every revision, Draft or committed, is a number from one global sequence. It steps by 2^32: the
-- numbers below a Draft number are free for partial commits of that Draft (partial.ts).
create sequence seq start with 4294967296 increment by 4294967296;

-- A project owns branches; everything else is owned by a branch. Project `default` is made by init.
create table project (id int generated always as identity primary key, name text not null unique);

-- A branch points at its last committed revision (head) and at its open one (draft). Its name is unique in its project.
create table branch (
  id          int generated always as identity primary key,
  project     int not null references project,
  name        text not null,
  head        bigint not null,           -- 0 = nothing committed yet
  draft       bigint not null,           -- allocated, has no rev row until commit
  forked_from bigint,                    -- revision this branch started from
  migrated    boolean not null default false, -- the Draft holds a migration (commit and revert clear it)
  migrated_tables uuid[],                -- the tables it migrated (a partial commit/revert takes them whole)
  sets        jsonb not null default '{}', -- the Draft's change sets: name -> items (changesets.ts); commit and revert clear it
  unique (project, name)
);

-- Tables a failed recompute (a derive job) leaves stale in the Draft of a branch (an unfinished one refuses commit as a job);
-- commit is refused while any is owed; a recompute of them that switches, or a full revert, clears them.
create table stale (branch int not null, tbl uuid not null, primary key (branch, tbl));

-- Committed revisions only. A Draft becomes a rev by getting this row.
create table rev (
  seq    bigint primary key,
  branch  int not null references branch,
  at      timestamptz not null default now(),
  message text check (octet_length(message) <= 2048)   -- the commit's (store/tx.ts `refusal`: invalid_data)
);

-- Which branches a branch sees, and up to which revision of each (itself: everything).
create table lineage (
  branch   int not null references branch,
  ancestor int not null references branch,
  upto     bigint not null,
  primary key (branch, ancestor)
);

-- Append-only row versions. tbl = uid of the table; tables themselves are rows of the
-- catalog table 00000000-… with data = { "schema": {…} }. id null = deleted from this seq on.
-- ended = seq of the next version of uid written by the SAME branch, set only for committed history (null = none yet, or
-- not sealed yet): a reader whose cut of that branch is >= ended can never see this version, so index ranges skip it. A
-- hint, never the rule (visible() decides): no Draft path reads or writes it; the `seal` job sets it after a commit.
create table ver (
  tbl    uuid not null,
  uid    uuid not null,
  seq    bigint not null,
  branch int not null,                -- no foreign key: its check costs ~0.45 s per 100k bulk-written rows
  id     text collate "C",          -- code point order: lists, keysets and the export agree with the index
  data   jsonb,
  note   jsonb,                       -- side values per plugin keyword (a formula that cannot be computed)
  ended  bigint,
  created text collate "C", updated text collate "C",   -- the row's first write, its data's last change (UTC ISO text: its order is time order)
  check (data is null or (created is not null and updated is not null)),   -- shown as system fields (versions.ts); a path that forgets them fails
  primary key (uid, branch, seq),     -- branch is implied by seq; it is here for the visibility probe
  unique (tbl, id, seq)
);
create index on ver (branch, seq, tbl, id);   -- a job's rows at G, by table in id order (export)

-- The one visibility rule. Revision `rev` of branch `branch` sees version (uid, seq) when it is
-- the newest version of uid written by a branch in the lineage, within that ancestor's cut.
create function visible(uid uuid, seq bigint, branch int, rev bigint) returns boolean
language sql stable as $$
  select max(n.seq) = $2 from ver n join lineage l on l.ancestor = n.branch
  where n.uid = $1 and l.branch = $3 and n.seq <= least(l.upto, $4)
$$;

-- `ended` is set for the versions a branch wrote up to `upto` (the seal job, retention.ts); none: 0. Not a column of branch:
-- the seal never locks the row every writer locks.
create table sealed (branch int primary key, upto bigint not null);

-- A job's generation G that became the Draft (the switch) continues the Draft it was built over: a version at G shows
-- that Draft's number in its token (fragments.ts `VERSION`), so a version the sweep moves from D to G keeps its token.
create table continued (seq bigint primary key, branch int not null, draft bigint not null);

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
-- catalog rows of all projects share one table uid: catalog reads go by the reader's lineage branches (versions.ts). The
-- predicate is on `tbl::text`, which no other index serves: the read cannot take (tbl, id, seq) over every project's catalog.
create index ver_catalog on ver (branch, id, seq) where tbl::text = '00000000-0000-0000-0000-000000000000';

-- Physical indexes on row versions by name (store/indexes.ts): a spec of table `tbl`, ready once built; `job` builds it.
create table idx (name text primary key, tbl uuid not null, spec jsonb not null, ready boolean not null default false, job bigint);

-- Requests: a call's request id with the result of its deciding transaction, per project. Kept (no expiry); a job a
-- result names is never pruned (jobs.ts enqueue), found by this index.
create table request (project int not null references project on delete cascade, id text not null, op text not null,
  result jsonb, primary key (project, id));
create index on request using hash ((result #>> '{}'));
-- Touches of a Draft (requests.ts): a row per committed transaction that locked it, its last statement; `k` touches in
-- one row once compacted. Kept.
create table touch (branch int not null, draft bigint not null, n bigint generated always as identity, k bigint not null default 1,
  primary key (branch, draft, n));

-- Retention. Soft delete is a time (null = live);
-- deleting a project stamps its live branches with the same time, so its restore brings back exactly those.
alter table project add deleted timestamptz, add retention jsonb;   -- retention: the policy of its branches
alter table branch add deleted timestamptz, add retention jsonb;    -- null: the project's policy; "off": never squashed automatically
alter table rev add pin text;                                        -- a pinned revision is never squashed
alter table request add at timestamptz not null default now();      -- forgetRequests(before) goes by it
create index on rev (branch, seq);
create index on lineage (ancestor, upto);                            -- fork points of a branch
-- A merge's source point per target (merge.ts): what the target already took is decided from these. Removed only by a purge.
-- at: the target's Draft that merged; whole: a complete merge of a revision, not reverted or split by a partial commit or
-- revert since (jobs.ts, partial.ts): its point is the next merge's base.
create table merged (branch int not null, source int not null, upto bigint not null, at bigint not null default 0, whole boolean not null default false,
  primary key (branch, source, upto));
create index on merged (source, upto);
create index on ver (branch, seq, uid) where id is null;             -- the squash's tombstone pass (store/retention.ts)
-- Rows of a Draft's change sets that stopped being a change (store/changesets.ts `leave`): they never come back.
create table set_left (branch int not null, draft bigint not null, uid uuid not null, primary key (branch, draft, uid));
