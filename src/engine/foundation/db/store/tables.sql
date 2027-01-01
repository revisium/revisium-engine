-- The storage format of these tables (owner `engine`, format.ts FORMAT) and of each owner's (runtime/plugin-host/storage.ts).
create table format (owner text primary key, version int not null);
