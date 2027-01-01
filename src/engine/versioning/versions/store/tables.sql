-- Append-only row versions. tbl = uid of the table; tables themselves are rows of the
-- catalog table 00000000-… with data = { "schema": {…} }. id null = deleted from this seq on.
-- ended = seq of the next version of uid written by the SAME branch, set only for committed history (null = none yet, or
-- not sealed yet): a reader whose cut of that branch is >= ended can never see this version, so index ranges skip it. A
-- hint, never the rule (visible() decides): no Draft path reads or writes it; the `seal` job sets it after a commit.
create table ver (
  tbl    uuid not null,
  uid    uuid not null,
  seq    bigint not null,
  branch int not null,                -- no foreign key: its check costs ~0.45 s per 100k bulk-written rows
  id     text collate "C",          -- code point order: lists, keysets and the export agree with the index
  data   jsonb,
  note   jsonb,                       -- side values per plugin keyword (a formula that cannot be computed)
  ended  bigint,
  created text collate "C", updated text collate "C",   -- the row's first write, its data's last change (UTC ISO text: its order is time order)
  check (data is null or (created is not null and updated is not null)),   -- shown as system fields; a path that forgets them fails
  primary key (uid, branch, seq),     -- branch is implied by seq; it is here for the visibility probe
  unique (tbl, id, seq)
);
create index on ver (branch, seq, tbl, id);   -- a job's rows at G, by table in id order (export)
-- catalog rows of all projects share one table uid: catalog reads go by the reader's lineage branches (store/visibility.ts
-- `ofTable`). The predicate is on `tbl::text`, which no other index serves: the read cannot take (tbl, id, seq) over every
-- project's catalog.
create index ver_catalog on ver (branch, id, seq) where tbl::text = '00000000-0000-0000-0000-000000000000';
create index on ver (branch, seq, uid) where id is null;             -- the squash's tombstone pass (operations/retention/store/squash.ts)

-- The one visibility rule. Revision `rev` of branch `branch` sees version (uid, seq) when it is
-- the newest version of uid written by a branch in the lineage, within that ancestor's cut.
create function visible(uid uuid, seq bigint, branch int, rev bigint) returns boolean
language sql stable as $$
  select max(n.seq) = $2 from ver n join lineage l on l.ancestor = n.branch
  where n.uid = $1 and l.branch = $3 and n.seq <= least(l.upto, $4)
$$;

-- A job's generation G that became the Draft (the switch) continues the Draft it was built over: a version at G shows
-- that Draft's number in its token (store/tokens.ts `VERSION`), so a version the sweep moves from D to G keeps its token.
create table continued (seq bigint primary key, branch int not null, draft bigint not null);

-- A merge's source point per target (store/merged.ts): what the target already took is decided from these. Removed only by a purge.
-- at: the target's Draft that merged; whole: a complete merge of a revision, not reverted or split by a partial commit or
-- revert since (store/merged.ts `unmerged`): its point is the next merge's base.
create table merged (branch int not null, source int not null, upto bigint not null, at bigint not null default 0, whole boolean not null default false,
  primary key (branch, source, upto));
create index on merged (source, upto);
