// Storage invariants, checked after a chain has settled, over the branches of one project. Each check returns the
// offending rows; a failure line starts with the invariant's number.
import type { At, Project, LinksApi } from '@revisium/engine';
import { q } from '../harness/db.ts';

const IDLE = `state in ('done', 'failed', 'cancelled')`;
const CHECKS: [string, string][] = [
  [
    'I1 ended: a version ends above its Head, or not at the next version of its uid on its branch up to Head',
    `select v.tbl, v.id, v.seq, v.ended from ver v join branch b on b.id = v.branch
     where b.project = $1 and (v.ended > b.head or (b.deleted is null and v.ended is distinct from (select min(n.seq)
       from ver n where n.uid = v.uid and n.branch = v.branch and n.seq > v.seq and n.seq <= b.head)))`,
  ],
  [
    'I2 lineage: a branch without itself, an ancestor cut above its Head, a fork not cut at its fork point or not seeing what its fork point saw',
    `select b.id, 'self' as why from branch b where b.project = $1
       and not exists (select from lineage l where l.branch = b.id and l.ancestor = b.id)
     union all select l.branch, 'above head' from lineage l join branch a on a.id = l.ancestor
       where a.project = $1 and l.branch <> l.ancestor and l.upto > a.head
     union all select b.id, 'fork point' from branch b join rev r on r.seq = b.forked_from where b.project = $1
       and not exists (select from lineage l where l.branch = b.id and l.ancestor = r.branch and l.upto = b.forked_from)
     union all select b.id, 'ancestors' from branch b join rev r on r.seq = b.forked_from where b.project = $1
       and not array(select ancestor from lineage where branch = b.id)
         @> array(select ancestor from lineage where branch = r.branch)`,
  ],
  [
    'I3 visibility: two visible rows with one id in a table at a Draft or Head',
    `select b.name, p.at, v.tbl, v.id from branch b cross join lateral (values (b.draft), (b.head)) p(at)
     join lineage l on l.branch = b.id join ver v on v.branch = l.ancestor and v.seq <= least(l.upto, p.at)
     where b.project = $1 and b.deleted is null and v.id is not null and visible(v.uid, v.seq, b.id, p.at)
     group by 1, 2, 3, 4 having count(*) > 1`,
  ],
  [
    'I5 indexes: a ready index without a valid PostgreSQL index, or an invalid one left',
    `select i.name from idx i where i.ready and not exists (select from pg_class c join pg_index x on x.indexrelid = c.oid
       where c.relname = i.name and x.indisvalid)
     union all select c.relname from pg_index x join pg_class c on c.oid = x.indexrelid
       join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'revisium' and not x.indisvalid`,
  ],
  [
    'I6 jobs: unfinished, replay rows, a lapsed lease, a stale table',
    `select j.id::text, j.kind, j.state from job j join branch b on b.id = j.branch where b.project = $1 and not j.${IDLE}
     union all select d.job::text, 'dirty', d.uid::text from dirty d join job j on j.id = d.job
       join branch b on b.id = j.branch where b.project = $1
     union all select name, 'lease', until::text from lease where until < now() - interval '1 minute'
     union all select s.branch::text, 'stale', s.tbl::text from stale s join branch b on b.id = s.branch where b.project = $1`,
  ],
  [
    'I7 bookkeeping: sealed above Head, touches of old Drafts (the last commit leaves its own one), a version above the Draft, a merge naming no revision, an automatic run left after it ended',
    `select s.branch::text, 'sealed' from sealed s join branch b on b.id = s.branch where b.project = $1 and s.upto > b.head
     union all select t.branch::text, 'touch' from touch t join branch b on b.id = t.branch
       where b.project = $1 and t.draft <> b.draft group by t.branch having count(*) > 1
     union all select v.id, 'above draft' from ver v join branch b on b.id = v.branch where b.project = $1 and v.seq > b.draft
     union all select m.branch::text, 'merged' from merged m join branch b on b.id = m.branch
       where b.project = $1 and not exists (select from rev r where r.seq = m.upto)
     union all select j.id::text, 'finished run' from job j join branch b on b.id = j.branch
       where b.project = $1 and j.kind in ('squash', 'seal') and j.key is not null and j.state = 'done'`,
  ],
  [
    'I10 squashed: a version below Head that no revision of its branch shows',
    `select v.tbl, v.id, v.seq from ver v join branch b on b.id = v.branch where b.project = $1 and v.ended <= b.head
       and not exists (select from rev r where r.branch = v.branch and r.seq >= v.seq and r.seq < v.ended)`,
  ],
  [
    'I9 purged: rows of a branch or project that is gone, an index entry of no table, an engine index without its entry',
    `select 'ver', branch::text from ver where branch not in (select id from branch)
     union all select t, b::text from (select 'touch', branch from touch union all select 'stale', branch from stale
       union all select 'merged', branch from merged union all select 'merged', source from merged) x(t, b)
       where b not in (select id from branch)
     union all select 'held', key from files_held where project not in (select id from project)
     union all select 'idx', name from idx i where not exists (select from ver v where v.uid = i.tbl)
     union all select 'index', c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'revisium' and c.relkind = 'i' and c.relname like 'ix\\_%' and c.relname not in (select name from idx)`,
  ],
];

// Seals and policy runs are not listed by `jobs`: they end first (at most 30 s), else I6 names them.
export async function invariants(project: number, url?: string): Promise<string[]> {
  const busy = `select from job j join branch b on b.id = j.branch where b.project = $1 and not j.${IDLE}`;
  for (const until = Date.now() + 30_000; (await q(busy, [project], url)).length && Date.now() < until;)
    await new Promise((r) => setTimeout(r, 20));
  const out: string[] = [];
  for (const [what, sql] of CHECKS) {
    const rows = await q(sql, sql.includes('$1') ? [project] : [], url);
    if (rows.length) out.push(`${what}: ${JSON.stringify(rows.slice(0, 5))}`);
  }
  return out;
}

// I4, by public reads: no reference to nothing at the given points. Each reference a row holds (linksFrom) names a row
// (x-link), a table (x-table: '#tables') or a field of a table's schema (x-field), which must exist at that point.
// A schema node as it applies: a `$ref` read in the bundled document (`$defs` by `$id`, or a local pointer), an array
// as its items; `walk` follows member names from the root.
const resolve = (doc: any, n: any): any => {
  if (typeof n?.$ref === 'string')
    return resolve(
      doc,
      doc.$defs?.[n.$ref] ??
        n.$ref
          .slice(2)
          .split('/')
          .reduce((x: any, k: string) => x?.[k], doc),
    );
  return n?.items ? resolve(doc, n.items) : n;
};
const walk = (doc: any, keys: string[]) =>
  keys.reduce((n: any, k) => resolve(doc, n?.properties?.[k]), resolve(doc, doc));

export async function dangling(p: Project<LinksApi>, points: At[]): Promise<string[]> {
  const out: string[] = [];
  for (const at of points) {
    const tables = await p.tables(at);
    const fieldOf = async (table: string, path: string) =>
      walk((await p.schema(at, table, { bundle: true })).schema, path.split('.'));
    for (const t of tables) {
      const doc = (await p.schema(at, t, { bundle: true })).schema;
      if (!/"x-(link|table|field)"/.test(JSON.stringify(doc))) continue;
      for (let next: string | undefined, page; !page || next; next = page.next) {
        page = await p.list(at, t, { after: next, limit: 1000 });
        for (const r of page.items)
          for (const l of await p.linksFrom(at, t, r.id)) {
            const node = walk(
              doc,
              l.path.filter((k) => !/^\d+$/.test(k)), // array positions are items
            );
            const there =
              l.table === '#tables'
                ? tables.includes(l.id)
                : node?.['x-field']
                  ? tables.includes(l.table) && (await fieldOf(l.table, l.id))
                  : await p.get(at, l.table, l.id);
            if (!there)
              out.push(`I4 dangling at ${JSON.stringify(at)}: ${t}/${r.id}/${l.path.join('/')} → ${l.table}/${l.id}`);
          }
      }
    }
  }
  return out;
}
