-- `ended` is set for the versions a branch wrote up to `upto` (the seal job, jobs/seal.ts); none: 0. Not a column of
-- branch: the seal never locks the row every writer locks.
create table sealed (branch int primary key, upto bigint not null);
