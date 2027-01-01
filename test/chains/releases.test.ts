// Story 27, two releases: last year's release (the test plugin `ratings` at release 1) keeps a review library; this
// year's (release 2) reads it as it was, refuses writes of its built-ins until `upgrade`, upgrades main (a rating keeps
// its stars and gains the new member), refuses a merge across built-in versions until the other branch is upgraded
// too, and refuses a package into a project of last year's release. Not modelled (the test built-ins): literals decide.
import {
  commit,
  draft,
  exportTo,
  fork,
  head,
  importFrom,
  merge,
  on,
  project,
  put,
  refused,
  release,
  rev,
  see,
  table,
  tables,
  upgrade,
} from '../dsl/actions.ts';
import { chain } from '../dsl/run.ts';
import { obj, str } from '../dsl/schema.ts';
import { engine } from '../harness/db.ts';

const reviews = obj({ title: str, rating: { $ref: 'builtin:Rating' } });
const ratingDiffers = [{ table: 'builtin:Rating' }];
const builtinsDiffer = [{ table: 'builtin:Badge' }, { table: 'builtin:Rating' }];
const thisYear = { engine: await engine(undefined, { release: 2 }) };

chain(
  "s27 two releases: last year's library reads the same; writes wait for upgrade; both sides upgraded merge",
  [
    release(1),
    project('studio'),
    table('reviews', reviews),
    put('reviews', 'sunrise', { title: 'Sunrise', rating: { stars: 4 } }),
    commit({ label: 'last-year' }),
    fork('archive', head()),
    on('archive', put('reviews', 'old-reel', { title: 'Old reel', rating: { stars: 2 } }), commit()),
    release(2),
    see(draft(), 'reviews', 'sunrise', { title: 'Sunrise', rating: { stars: 4 } }),
    refused(
      'upgrade_required',
      ratingDiffers,
      put('reviews', 'harbour', { title: 'Harbour', rating: { stars: 5, votes: 3 } }),
    ),
    upgrade(),
    see(draft(), 'reviews', 'sunrise', { title: 'Sunrise', rating: { stars: 4, votes: 0 } }),
    put('reviews', 'harbour', { title: 'Harbour', rating: { stars: 5, votes: 3 } }),
    commit(),
    see(rev('last-year'), 'reviews', 'sunrise', { title: 'Sunrise', rating: { stars: 4 } }),
    refused('upgrade_required', builtinsDiffer, merge(head('archive'))),
    on('archive', upgrade(), commit()),
    merge(head('archive')),
    see(draft(), 'reviews', 'old-reel', { title: 'Old reel', rating: { stars: 2, votes: 0 } }),
    commit(),
    exportTo(head(), 'studio-package'),
    release(1),
    project('last-year-copy'),
    release(2),
    refused('upgrade_required', builtinsDiffer, importFrom('studio-package')),
    tables(draft(), []),
  ],
  thisYear,
);
