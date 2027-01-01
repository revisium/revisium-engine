-- Physical indexes on row versions by name (data/indexes): a spec of table `tbl`, ready once built; `job` builds it.
create table idx (name text primary key, tbl uuid not null, spec jsonb not null, ready boolean not null default false, job bigint);
