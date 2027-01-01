-- The audit module's tables, its storage `audit` at format 1. No foreign key to an engine
-- table: the journal of a purged project or branch stays.
create sequence audit_id;
-- Who called: the host's actor ids, by number. `ext` null: erased; '': the system (a job no recorded call queued).
create table audit_actor (n int generated always as identity primary key, ext text unique);
-- One event per recorded call and per job phase. level: 1 admin, 2 changes, 3 edits; at: the transaction's now().
create table audit_event (
  id bigint primary key default nextval('audit_id'), project int not null, branch int, actor int, op text not null,
  level smallint not null, at timestamptz not null default now(), job bigint, request_id text, rev bigint, detail jsonb
);
create index on audit_event (project, id);
create index on audit_event (project, actor, id);
create index on audit_event (job) where job is not null;
create index on audit_event (project, rev) where rev is not null;
create index on audit_event (at);
-- Who wrote rows (level edits): one record per call, branch, table and op. `uids` null: every row of the table the call
-- stamped (a package's piece); `n`: how many rows. at: the instant the base stamps into the versions it writes.
create table audit_edit (
  id bigint primary key default nextval('audit_id'), project int not null, branch int not null, actor int,
  op text not null, at timestamptz not null default now(), job bigint, tbl uuid not null, uids uuid[], n int not null
);
create index on audit_edit (project, at, id);
-- What the cut left of the edits: per day (UTC), project, branch, actor (0: none) and table, how many edits and rows.
create table audit_digest (project int, branch int, actor int, tbl uuid, day date, calls bigint, rows bigint,
  primary key (project, branch, actor, tbl, day));
-- The installation's settings once set: `events`, `edits`, how long each is kept ('90d'; null: forever).
create table audit_keep (setting text primary key, value text);
