-- Rows of a Draft's change sets that stopped being a change (store/changesets.ts `leaveSets`): they never come back.
create table set_left (branch int not null, draft bigint not null, uid uuid not null, primary key (branch, draft, uid));
