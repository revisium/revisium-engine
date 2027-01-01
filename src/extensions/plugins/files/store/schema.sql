-- Holds: project `project` holds external resource `key` (a file id; `info`: what its upload was told). A job's
-- holds are staged (`job`) and promoted (job null) at its switch; released at its cleanup and at the project's purge.
create table files_held (key text not null, project int not null, job bigint, info jsonb);
create unique index on files_held (key, project, coalesce(job, 0));
-- Keys no project holds any more: the host deletes the bytes, then forgets them; until then a new hold of one is refused.
create table files_freed (key text primary key);
