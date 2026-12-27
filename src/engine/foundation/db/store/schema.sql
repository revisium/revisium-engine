-- `ended` is set for the versions a branch wrote up to `upto` (the seal job, retention.ts); none: 0. Not a column of branch:
-- the seal never locks the row every writer locks.
create table sealed (branch int primary key, upto bigint not null);

-- Physical indexes on row versions by name (data/indexes): a spec of table `tbl`, ready once built; `job` builds it.
create table idx (name text primary key, tbl uuid not null, spec jsonb not null, ready boolean not null default false, job bigint);

-- Rows of a Draft's change sets that stopped being a change (store/changesets.ts `leaveSets`): they never come back.
create table set_left (branch int not null, draft bigint not null, uid uuid not null, primary key (branch, draft, uid));
