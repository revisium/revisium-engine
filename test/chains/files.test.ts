// Files: a new file is pending until uploaded, and a commit (the whole Draft, or a selection that shows it) publishes it
// as it is; a write keeps a known file's receipt; a migration carries it; a squash leaves the receipt in the project's
// hold.
// Across projects: a key is freed only when its last holder is purged; a freed key refuses a new hold until forgotten;
// an import shares a file the installation holds with the same description, a failed one holds nothing. Not modelled
// (the File definition): literals decide.
import {
  as,
  commit,
  corrupt,
  deleteProject,
  exportTo,
  forgetFreed,
  freed,
  importFrom,
  migrate,
  project,
  purgeProject,
  put,
  putMany,
  refused,
  rev,
  see,
  squash,
  table,
  upload,
  draft,
  head,
  blankFile,
} from '../dsl/actions.ts';
import { test } from 'vitest';
import { chain } from '../dsl/run.ts';
import { arr, obj, str } from '../dsl/schema.ts';

const file = { $ref: 'builtin:File' };
const pending = (fileId: string, about = {}) => ({ fileId, status: 'pending', url: '', ...blankFile, ...about });
const uploaded = (fileId: string, about: object = { hash: `sha1:${fileId}` }) => ({
  fileId,
  status: 'uploaded',
  url: `/files/${fileId}`,
  ...blankFile,
  ...about,
});

chain('files: pending until uploaded; a commit, whole or selected, publishes a pending file; receipts are kept', [
  table('posts', obj({ title: str, cover: file, gallery: arr(file) })),
  put('posts', 'spring', {
    title: 'Spring',
    cover: { fileId: 'spring-cover', status: 'uploaded', url: 'forged' },
    gallery: [],
  }),
  see(draft(), 'posts', 'spring', { title: 'Spring', cover: pending('spring-cover'), gallery: [] }),
  put('posts', 'summer', { title: 'Summer', cover: { fileId: 'summer-cover' }, gallery: [{ fileId: 'beach-photo' }] }),
  commit({ label: 'with-pending' }),
  see(rev('with-pending'), 'posts', 'summer', {
    title: 'Summer',
    cover: pending('summer-cover'),
    gallery: [pending('beach-photo')],
  }),
  refused('not_found', undefined, upload('posts', 'spring', 'missing-file')),
  upload('posts', 'spring', 'spring-cover'),
  as({ request: 'summer-cover-upload' }, upload('posts', 'summer', 'summer-cover')),
  upload('posts', 'summer', 'beach-photo'),
  commit({ label: 'published' }),
  put('posts', 'spring', { title: 'Spring!', cover: pending('spring-cover'), gallery: [] }),
  see(draft(), 'posts', 'spring', { title: 'Spring!', cover: uploaded('spring-cover'), gallery: [] }),
  put('posts', 'summer', { title: 'Summer!', cover: { fileId: 'autumn-cover' }, gallery: [uploaded('beach-photo')] }),
  as({ request: 'summer-cover-upload' }, upload('posts', 'summer', 'summer-cover')), // a replay: the cover is gone
  commit({ select: [{ table: 'posts', id: 'spring' }] }),
  commit({ select: [{ table: 'posts', id: 'summer', path: ['title'] }] }),
  see(head(), 'posts', 'summer', {
    title: 'Summer!',
    cover: uploaded('summer-cover'),
    gallery: [uploaded('beach-photo')],
  }),
  commit({ select: [{ table: 'posts', id: 'summer', path: ['cover'] }] }),
  see(head(), 'posts', 'summer', {
    title: 'Summer!',
    cover: pending('autumn-cover'),
    gallery: [uploaded('beach-photo')],
  }),
  upload('posts', 'summer', 'autumn-cover', { size: 1, mimeType: 'image/png', hash: 'autumn' }),
  migrate([{ op: 'move', table: 'posts', path: ['cover'], to: ['image'] }]),
  see(draft(), 'posts', 'summer', {
    title: 'Summer!',
    image: uploaded('autumn-cover', { size: 1, mimeType: 'image/png', hash: 'autumn' }),
    gallery: [uploaded('beach-photo')],
  }),
  commit(),
]);

// A file only squashed versions showed: written again, it is uploaded with its description (the receipt is the hold).
chain('files: a squash removes the only version that showed a file; written again, it keeps its receipt', [
  table('posts', obj({ title: str, cover: file })),
  put('posts', 'launch', { title: 'Launch', cover: { fileId: 'first-cover' } }),
  upload('posts', 'launch', 'first-cover', { size: 1, mimeType: 'image/png', hash: 'first', fileName: 'first.png' }),
  commit(),
  put('posts', 'launch', { title: 'Launch', cover: { fileId: 'second-cover' } }),
  upload('posts', 'launch', 'second-cover'),
  commit(),
  squash({ policy: { keepLast: 1 } }),
  put('posts', 'launch', { title: 'Launch', cover: { fileId: 'first-cover' } }),
  see(draft(), 'posts', 'launch', {
    title: 'Launch',
    cover: uploaded('first-cover', { size: 1, mimeType: 'image/png', hash: 'first', fileName: 'first.png' }),
  }),
]);

const photos = obj({ title: str, photo: file });
const reviews = obj({ text: str });
// Holds are the installation's: the key is new in every run of the file.
const sunsetPhoto = `sunset-photo-${process.pid}-${Date.now()}`;
const sunset = { title: 'Sunset', photo: { fileId: sunsetPhoto } };
const sunsetFile = { size: 5, mimeType: 'image/jpeg', hash: 'sha256:aa' };
chain('files across projects: holds, freed keys, and what an import shares', [
  project('first-shop'),
  table('photos', photos),
  table('reviews', reviews),
  put('photos', 'sunset', sunset),
  upload('photos', 'sunset', sunsetPhoto, sunsetFile),
  put('reviews', 'great', { text: 'Great' }),
  commit({ label: 'first-shop-ready' }),
  exportTo(rev('first-shop-ready'), 'first-shop-package'),
  corrupt('first-shop-package', 'late-failure-package', { table: 'reviews', id: 'great', data: { text: 7 } }),
  project('second-shop'),
  table('photos', photos),
  put('photos', 'sunset', sunset),
  refused('exists', undefined, upload('photos', 'sunset', sunsetPhoto, { ...sunsetFile, size: 6 })),
  upload('photos', 'sunset', sunsetPhoto, sunsetFile),
  commit(),
  deleteProject('first-shop'),
  purgeProject('first-shop'),
  freed([]),
  project('copy'),
  importFrom('first-shop-package'),
  see(draft(), 'photos', 'sunset', { title: 'Sunset', photo: uploaded(sunsetPhoto, sunsetFile) }),
  project('failed-copy'),
  refused('invalid_data', undefined, importFrom('late-failure-package')),
  deleteProject('second-shop'),
  purgeProject('second-shop'),
  freed([]),
  deleteProject('copy'),
  purgeProject('copy'),
  freed([sunsetPhoto]),
  project('late-copy'),
  importFrom('first-shop-package'),
  see(draft(), 'photos', 'sunset', { title: 'Sunset', photo: pending(sunsetPhoto, sunsetFile) }),
  commit(),
  refused('exists', undefined, upload('photos', 'sunset', sunsetPhoto, sunsetFile)),
  forgetFreed([sunsetPhoto]),
  refused('exists', undefined, upload('photos', 'sunset', sunsetPhoto, { ...sunsetFile, hash: 'sha256:bb' })),
  upload('photos', 'sunset', sunsetPhoto, sunsetFile),
  freed([]),
  commit(),
]);

// Regression and feature tests (counted apart): files of other rows and usage, to the end of the file.
// Another row's uploaded file does not count: a new row naming it holds it pending, and its commit publishes it pending.
chain('files: a new row naming a file another row uploaded holds it pending; its commit publishes it pending', [
  table('posts', obj({ title: str, cover: file })),
  put('posts', 'spring', { title: 'Spring', cover: { fileId: 'shared-cover' } }),
  upload('posts', 'spring', 'shared-cover'),
  commit(),
  put('posts', 'summer', { title: 'Summer', cover: { fileId: 'shared-cover' } }),
  see(draft(), 'posts', 'summer', { title: 'Summer', cover: pending('shared-cover') }),
  commit(),
  see(head(), 'posts', 'summer', { title: 'Summer', cover: pending('shared-cover') }),
]);

// An upload names the file and sizes an image from what the host reports; a file that is not an image has width and
// height 0, whatever the host reports. What the client sends beside `fileId` is not kept, for a new file or a known one (a known file was the
// client's value with the stored members over it, so a key outside the document stayed and the write was refused).
const harbourInfo = { size: 7, mimeType: 'image/png', hash: 'sha256:harbour', fileName: 'harbour.png', width: 640 };
const notesInfo = { size: 3, mimeType: 'application/pdf', hash: 'sha256:notes', fileName: 'notes.pdf' };
const notesSize = { width: 10, height: 5 };
chain(
  'files: an upload fills the members from what the host reports; what the client sends beside fileId is not kept',
  [
    table('photos', obj({ title: str, photo: file })),
    put('photos', 'harbour', { title: 'Harbour', photo: { fileId: 'harbour-photo', fileName: 'mine.png', width: 9 } }),
    see(draft(), 'photos', 'harbour', { title: 'Harbour', photo: pending('harbour-photo') }),
    upload('photos', 'harbour', 'harbour-photo', { ...harbourInfo, height: 480 }),
    see(draft(), 'photos', 'harbour', {
      title: 'Harbour',
      photo: uploaded('harbour-photo', { ...harbourInfo, height: 480 }),
    }),
    put('photos', 'harbour', {
      title: 'Harbour!',
      photo: { fileId: 'harbour-photo', fileName: 'mine.png', width: 9, caption: 'mine' },
    }),
    see(draft(), 'photos', 'harbour', {
      title: 'Harbour!',
      photo: uploaded('harbour-photo', { ...harbourInfo, height: 480 }),
    }),
    put('photos', 'notes', { title: 'Notes', photo: { fileId: 'notes-pdf' } }),
    upload('photos', 'notes', 'notes-pdf', { ...notesInfo, ...notesSize }),
    see(draft(), 'photos', 'notes', {
      title: 'Notes',
      photo: uploaded('notes-pdf', { ...notesInfo, width: 0, height: 0 }),
    }),
  ],
);

// Usage (the holds are in the files plugin's own tables): usage counts each key a project holds
// once, with the size its upload was told; a pending file counts nothing; a shared file counts in each project. A
// cascade delete and restore of branches changes no hold; a branch purge keeps the receipt (a hold is the project's);
// a project purge takes its usage away and frees the key no other project holds.
import { deleteBranch, fork, on, purgeBranch, restoreBranch, usage } from '../dsl/actions.ts';

const harbourPhoto = `harbour-photo-${process.pid}-${Date.now()}`;
const lighthousePhoto = `lighthouse-photo-${process.pid}-${Date.now()}`;
const harbourFile = { size: 5, mimeType: 'image/jpeg', hash: 'sha256:harbour' };
const lighthouseFile = { size: 7, mimeType: 'image/png', hash: 'sha256:lighthouse' };
const harbourWith = (fileId: string) => ({ title: 'Harbour', photo: { fileId } });
chain('file usage: per project from its holds; branch delete, restore and purge keep them; a project purge ends them', [
  project('gallery'),
  table('photos', photos),
  put('photos', 'harbour', harbourWith(harbourPhoto)),
  usage(['gallery'], { gallery: [0, 0], here: [0, 0] }),
  upload('photos', 'harbour', harbourPhoto, harbourFile),
  put('photos', 'harbour-at-night', { title: 'Harbour at night', photo: { fileId: harbourPhoto } }),
  upload('photos', 'harbour-at-night', harbourPhoto, harbourFile),
  commit({ label: 'gallery-ready' }),
  usage(['gallery'], { gallery: [1, 5], here: [1, 5] }),
  exportTo(rev('gallery-ready'), 'gallery-package'),
  fork('edits', head()),
  fork('edits-review', head('edits')),
  on('edits', put('photos', 'harbour', harbourWith(lighthousePhoto))),
  on('edits', upload('photos', 'harbour', lighthousePhoto, lighthouseFile)),
  usage(['gallery'], { gallery: [2, 12], here: [2, 12] }),
  deleteBranch('edits', { cascade: true }),
  restoreBranch('edits', { cascade: true }),
  usage(['gallery'], { gallery: [2, 12], here: [2, 12] }),
  deleteBranch('edits', { cascade: true }),
  purgeBranch('edits', { cascade: true }),
  usage(['gallery'], { gallery: [2, 12], here: [2, 12] }),
  put('photos', 'harbour', harbourWith(lighthousePhoto)),
  see(draft(), 'photos', 'harbour', { title: 'Harbour', photo: uploaded(lighthousePhoto, lighthouseFile) }),
  project('archive'),
  importFrom('gallery-package'),
  usage(['gallery', 'archive'], { archive: [1, 5], gallery: [2, 12], here: [1, 5] }),
  deleteProject('gallery'),
  purgeProject('gallery'),
  usage(['gallery', 'archive'], { archive: [1, 5], here: [1, 5] }),
  freed([lighthousePhoto]),
  forgetFreed([lighthousePhoto]),
  freed([]),
]);

// Old revisions name a file by its id: an uploaded file's bytes are never replaced. Its project uploads it again only
// with the same hash and size, in this row or another; other bytes take a new file value.
const posterPhoto = `poster-photo-${process.pid}-${Date.now()}`;
const replacementPhoto = `replacement-photo-${process.pid}-${Date.now()}`;
const posterFile = { size: 5, mimeType: 'image/jpeg', hash: 'sha256:poster' };
chain('files: an uploaded file is uploaded again only with the same hash and size; other bytes need a new file', [
  project('posters'),
  table('photos', photos),
  put('photos', 'poster', { title: 'Poster', photo: { fileId: posterPhoto } }),
  upload('photos', 'poster', posterPhoto, posterFile),
  commit(),
  upload('photos', 'poster', posterPhoto, posterFile),
  refused('exists', undefined, upload('photos', 'poster', posterPhoto, { ...posterFile, size: 6 })),
  refused('exists', undefined, upload('photos', 'poster', posterPhoto, { ...posterFile, hash: 'sha256:other' })),
  put('photos', 'poster-copy', { title: 'Poster copy', photo: { fileId: posterPhoto } }),
  refused('exists', undefined, upload('photos', 'poster-copy', posterPhoto, { ...posterFile, size: 6 })),
  upload('photos', 'poster-copy', posterPhoto, posterFile),
  put('photos', 'poster', { title: 'Poster', photo: { fileId: replacementPhoto } }),
  upload('photos', 'poster', replacementPhoto, { ...posterFile, size: 6 }),
  see(draft(), 'photos', 'poster', { title: 'Poster', photo: uploaded(replacementPhoto, { ...posterFile, size: 6 }) }),
  usage(['posters'], { posters: [2, 11], here: [2, 11] }),
]);

// Regression: a squashed file's receipt went also to a file whose id ends with its id (`dir/<id>`): two copies of one.
chain('files: a squashed file written again beside a file whose id ends with its id; only the same id is uploaded', [
  table('posts', obj({ title: str, cover: file, gallery: arr(file) })),
  put('posts', 'launch', { title: 'Launch', cover: { fileId: 'launch-cover' }, gallery: [] }),
  upload('posts', 'launch', 'launch-cover'),
  commit(),
  put('posts', 'launch', { title: 'Launch', cover: { fileId: 'next-cover' }, gallery: [] }),
  upload('posts', 'launch', 'next-cover'),
  commit(),
  squash({ policy: { keepLast: 1 } }),
  put('posts', 'launch', {
    title: 'Launch',
    cover: { fileId: 'launch-cover' },
    gallery: [{ fileId: 'dir/launch-cover' }],
  }),
  see(draft(), 'posts', 'launch', {
    title: 'Launch',
    cover: uploaded('launch-cover'),
    gallery: [pending('dir/launch-cover')],
  }),
]);

// Regression: the files a write knows were found by `<row id>/<fileId>`: row `cards` with file `deck/ace` and row
// `cards/deck` with file `ace` shared one key, and the new row took the other's uploaded file.
chain('files: in one putMany, a row and a new row whose id and file id join to the same text keep their own files', [
  table('posts', obj({ title: str, cover: file })),
  put('posts', 'cards', { title: 'Cards', cover: { fileId: 'deck/ace' } }),
  upload('posts', 'cards', 'deck/ace'),
  putMany('posts', [
    { id: 'cards', data: { title: 'Cards!', cover: { fileId: 'deck/ace' } } },
    { id: 'cards/deck', data: { title: 'Deck', cover: { fileId: 'ace' } } },
  ]),
  see(draft(), 'posts', 'cards', { title: 'Cards!', cover: uploaded('deck/ace') }),
  see(draft(), 'posts', 'cards/deck', { title: 'Deck', cover: pending('ace') }),
]);

// Regression: a partial commit's row is prepared as a write, so the title alone published the cover the Draft uploaded
// since. Each field keeps the file its side holds: Head the pending cover, the Draft the uploaded one.
chain('files: a partial commit of another field publishes the file as Head holds it, not as the Draft uploaded it', [
  table('posts', obj({ title: str, cover: file })),
  put('posts', 'launch', { title: 'Launch', cover: { fileId: 'launch-cover' } }),
  commit(),
  upload('posts', 'launch', 'launch-cover'),
  put('posts', 'launch', { title: 'Launch!', cover: { fileId: 'launch-cover' } }),
  commit({ select: [{ table: 'posts', id: 'launch', path: ['title'] }] }),
  see(head(), 'posts', 'launch', { title: 'Launch!', cover: pending('launch-cover') }),
  see(draft(), 'posts', 'launch', { title: 'Launch!', cover: uploaded('launch-cover') }),
  commit(),
  see(head(), 'posts', 'launch', { title: 'Launch!', cover: uploaded('launch-cover') }),
]);

// Regression: a committed file can be pending with the description of its bytes (an import the host has not fetched
// yet). Exported again and imported where those bytes are held, it is shared: uploaded, with its url.
const lanternPhoto = `lantern-photo-${process.pid}-${Date.now()}`;
const lanternFile = { size: 4, mimeType: 'image/jpeg', hash: 'sha256:lantern' };
chain('files: a pending file with a description, imported where its bytes are held, arrives uploaded', [
  project('lantern-origin'),
  table('photos', photos),
  put('photos', 'lantern', { title: 'Lantern', photo: { fileId: lanternPhoto } }),
  upload('photos', 'lantern', lanternPhoto, lanternFile),
  commit({ label: 'lantern-ready' }),
  exportTo(rev('lantern-ready'), 'lantern-package'),
  deleteProject('lantern-origin'),
  purgeProject('lantern-origin'),
  forgetFreed([lanternPhoto]),
  project('lantern-mirror'),
  importFrom('lantern-package'),
  commit({ label: 'lantern-mirrored' }),
  see(rev('lantern-mirrored'), 'photos', 'lantern', { title: 'Lantern', photo: pending(lanternPhoto, lanternFile) }),
  exportTo(rev('lantern-mirrored'), 'lantern-mirror-package'),
  project('lantern-holder'),
  importFrom('lantern-package'),
  upload('photos', 'lantern', lanternPhoto, lanternFile),
  project('lantern-copy'),
  importFrom('lantern-mirror-package'),
  see(draft(), 'photos', 'lantern', { title: 'Lantern', photo: uploaded(lanternPhoto, lanternFile) }),
]);

// Regression: an upload gave every place of the file the last place's description. Each keeps its own under what the
// host reports, in either order of the fields.
const pairPhoto = `pair-photo-${process.pid}-${Date.now()}`;
const pairBytes = { size: 5, mimeType: 'image/jpeg', hash: 'sha256:pair' };
const described = (fileName: string) => ({ ...uploaded(pairPhoto, pairBytes), fileName });
const pairs = obj({ title: str, front: file, back: file });
chain('files: an upload of a file at two places keeps the description of each place', [
  project('pair-origin'),
  table('photos', pairs),
  put('photos', 'ab', { title: 'AB', front: { fileId: 'front' }, back: { fileId: 'back' } }),
  put('photos', 'ba', { title: 'BA', front: { fileId: 'front' }, back: { fileId: 'back' } }),
  commit({ label: 'pair-ready' }),
  exportTo(rev('pair-ready'), 'pair-plain'),
  corrupt('pair-plain', 'pair-one', {
    table: 'photos',
    id: 'ab',
    data: { title: 'AB', front: described('first.jpg'), back: described('second.jpg') },
  }),
  corrupt('pair-one', 'pair-package', {
    table: 'photos',
    id: 'ba',
    data: { title: 'BA', front: described('second.jpg'), back: described('first.jpg') },
  }),
  project('pair-copy'),
  importFrom('pair-package'),
  upload('photos', 'ab', pairPhoto, { size: 5, hash: 'sha256:pair' }),
  upload('photos', 'ba', pairPhoto, { size: 5, hash: 'sha256:pair' }),
  see(draft(), 'photos', 'ab', { title: 'AB', front: described('first.jpg'), back: described('second.jpg') }),
  see(draft(), 'photos', 'ba', { title: 'BA', front: described('second.jpg'), back: described('first.jpg') }),
]);

// Known gaps, the same on next (the files plugin's card).
test.todo('files: an upload in a third project is exists while an import stages a hold of that key with other bytes');
test.todo("files: a migration that adds a file field to filled rows treats its own staged rows as the file's history");
test.todo("files: a copy of a row writes the older row's receipt into the project's hold of that key");
test.todo('files: an import switching while a sibling branch uploads the same key keeps one hold, no unique violation');
test.todo('files: an imported file described with an empty hash keeps its size: an upload of another size is exists');
