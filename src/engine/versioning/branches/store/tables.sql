-- Every revision, Draft or committed, is a number from one global sequence. It steps by 2^32: the
-- numbers below a Draft number are free for partial commits of that Draft (operations/partial/partial.ts).
create sequence seq start with 4294967296 increment by 4294967296;

-- A project owns branches; everything else is owned by a branch. Project `default` is made by init.
-- Soft delete is a time (null = live); deleting a project stamps its live branches with the same time, so its restore
-- brings back exactly those.
create table project (
  id        int generated always as identity primary key,
  name      text not null unique,
  deleted   timestamptz,
  retention jsonb                        -- the policy of its branches
);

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
  sets        jsonb not null default '{}', -- the Draft's change sets: name -> items (operations/partial/change-sets.ts); commit and revert clear it
  deleted     timestamptz,
  retention   jsonb,                     -- null: the project's policy; "off": never squashed automatically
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
  message text check (octet_length(message) <= 2048),   -- the commit's (db pg-errors.ts: invalid_data)
  pin     text                                         -- a pinned revision is never squashed
);
create index on rev (branch, seq);

-- Which branches a branch sees, and up to which revision of each (itself: everything).
create table lineage (
  branch   int not null references branch,
  ancestor int not null references branch,
  upto     bigint not null,
  primary key (branch, ancestor)
);
create index on lineage (ancestor, upto);   -- fork points of a branch
