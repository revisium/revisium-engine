-- Requests: a call's request id with the result of its deciding transaction, per project. Kept until forgetRequests
-- (before), which goes by `at`; a job a result names is never pruned (runtime/jobs/store/queue.ts `pruneFinished`), found by this index.
create table request (project int not null references project on delete cascade, id text not null, op text not null,
  result jsonb, at timestamptz not null default now(), primary key (project, id));
create index on request using hash ((result #>> '{}'));

-- Touches of a Draft (draft-version.ts): a row per committed transaction that locked it; `k` touches in one row once compacted.
-- Kept.
create table touch (branch int not null, draft bigint not null, n bigint generated always as identity, k bigint not null default 1,
  primary key (branch, draft, n));
