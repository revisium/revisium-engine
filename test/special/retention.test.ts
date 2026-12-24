// Retention policies over back-dated revisions: commit times are not literals in chains, so the revisions of one
// branch are rewritten in SQL to fixed times of 2025, and the dry run (`retained`) names what each rule keeps.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { closeAll, DB, engine, q } from '../harness/db.ts';
import { obj, str } from '../dsl/schema.ts';

after(closeAll);

const moments: [string, string][] = [
  ['september', '2025-09-10T10:00Z'],
  ['early-october', '2025-10-05T09:00Z'],
  ['late-october', '2025-10-20T09:00Z'],
  ['november-morning', '2025-11-03T08:00Z'],
  ['november-evening', '2025-11-03T18:00Z'],
  ['december-first', '2025-12-01T10:00Z'],
  ['december-eighth-morning', '2025-12-08T09:00Z'],
  ['head', '2025-12-08T11:00Z'],
];

void test('policies on back-dated revisions: the newest of each period, keepWithin from the newest revision, keepFirst from the oldest; an empty policy is refused', async () => {
  const root = await engine(DB, { worker: false });
  await root.createProject('archive', { tables: { notes: obj({ text: str }) } });
  const archive = await root.project('archive');
  await archive.commit('main');
  const [{ id: main }] = await q(
    `select b.id from branch b join project p on p.id = b.project where p.name = 'archive'`,
  );
  await q('delete from rev where branch = $1 and seq <> (select head from branch where id = $1)', [main]);
  await q(
    `insert into rev (seq, branch, at) select (select head from branch where id = $1) - 100 + i, $1, t::timestamptz
     from unnest($2::text[]) with ordinality x(t, i)`,
    [main, moments.slice(0, -1).map(([, at]) => at)],
  );
  await q('update rev set at = $2 where seq = (select head from branch where id = $1)', [main, moments.at(-1)![1]]);
  const seqs = (await q('select seq::text from rev where branch = $1 order by seq', [main])).map((r) => r.seq);
  const kept = async (policy: object) =>
    Object.fromEntries(
      (await archive.squash('main', { policy, dry: true }))
        .result!.filter((r) => r.keep.length)
        .map((r) => [moments[seqs.indexOf(r.rev)][0], r.keep.join(' ')]),
    );
  assert.deepEqual(await kept({ keepDaily: 2 }), { 'december-first': 'daily', head: 'daily head' });
  assert.deepEqual(await kept({ keepMonthly: 2 }), { 'november-evening': 'monthly', head: 'head monthly' });
  assert.deepEqual(await kept({ keepFirst: 2 }), { september: 'first', 'early-october': 'first', head: 'head' });
  assert.deepEqual(await kept({ keepWithin: '10d' }), {
    'december-first': 'within',
    'december-eighth-morning': 'within',
    head: 'head within',
  });
  for (const policy of [{}, { keepLast: 0 }, { keepWithin: '3w' }])
    await assert.rejects(
      archive.squash('main', { policy, dry: true }),
      { code: 'unsupported' },
      JSON.stringify(policy),
    );
});
