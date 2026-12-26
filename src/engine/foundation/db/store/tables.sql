-- The storage format of these tables (owner `engine`, format.ts FORMAT) and of each owner's (contract/storage.ts).
create table format (owner text primary key, version int not null);
