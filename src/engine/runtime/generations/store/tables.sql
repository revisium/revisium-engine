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
