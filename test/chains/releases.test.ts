// Story 27, two releases: last year's release (File@1) keeps a media library; this year's (File@3) reads it as it was,
// refuses writes of files until `upgrade`, upgrades main (an uploaded cover stays uploaded and gains the new members),
// refuses a merge across File versions until the other branch is upgraded too, and refuses a package into a project
// of last year's release. Not modelled (the File definition): literals decide.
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
  upload,
  blankFile,
} from '../dsl/actions.ts';
import { chain } from '../dsl/run.ts';
import { obj, str } from '../dsl/schema.ts';

const assets = obj({ title: str, cover: { $ref: 'builtin:File' } });
const lastYearCover = (fileId: string) => ({ fileId, status: 'uploaded', url: `/files/${fileId}` });
const upgradedCover = (fileId: string) => ({ ...lastYearCover(fileId), ...blankFile });
const fileVersionDiffers = [{ table: 'builtin:File' }];

chain("s27 two releases: last year's library reads the same; writes wait for upgrade; both sides upgraded merge", [
  release(1),
  project('studio'),
  table('assets', assets),
  put('assets', 'sunrise', { title: 'Sunrise', cover: { fileId: 'sunrise-cover' } }),
  see(draft(), 'assets', 'sunrise', {
    title: 'Sunrise',
    cover: { fileId: 'sunrise-cover', status: 'pending', url: '' },
  }),
  upload('assets', 'sunrise', 'sunrise-cover'),
  commit({ label: 'last-year' }),
  fork('archive', head()),
  on('archive', put('assets', 'old-reel', { title: 'Old reel', cover: { fileId: 'reel-cover' } })),
  on('archive', upload('assets', 'old-reel', 'reel-cover'), commit()),
  release(3),
  see(draft(), 'assets', 'sunrise', { title: 'Sunrise', cover: lastYearCover('sunrise-cover') }),
  refused(
    'upgrade_required',
    fileVersionDiffers,
    put('assets', 'harbour', { title: 'Harbour', cover: { fileId: 'harbour-cover' } }),
  ),
  upgrade(),
  see(draft(), 'assets', 'sunrise', { title: 'Sunrise', cover: upgradedCover('sunrise-cover') }),
  put('assets', 'harbour', { title: 'Harbour', cover: { fileId: 'harbour-cover' } }),
  upload('assets', 'harbour', 'harbour-cover', { size: 3, mimeType: 'image/png', hash: 'harbour' }),
  commit(),
  see(rev('last-year'), 'assets', 'sunrise', { title: 'Sunrise', cover: lastYearCover('sunrise-cover') }),
  refused('upgrade_required', fileVersionDiffers, merge(head('archive'))),
  on('archive', upgrade(), commit()),
  merge(head('archive')),
  see(draft(), 'assets', 'old-reel', { title: 'Old reel', cover: upgradedCover('reel-cover') }),
  commit(),
  exportTo(head(), 'studio-package'),
  release(1),
  project('last-year-copy'),
  release(3),
  refused('upgrade_required', fileVersionDiffers, importFrom('studio-package')),
  tables(draft(), []),
]);

// Regression and feature tests (counted apart): File@3, to the end of the file. File@3 adds
// `fileName`, `width` and `height` from `upload`'s info (0 for a file that is not an image); File@2 rows move by `upgrade`.
const uploadedPhoto = (fileId: string, info: object) => ({
  fileId,
  status: 'uploaded',
  url: `/files/${fileId}`,
  ...info,
});
const sunsetInfo = { size: 5, mimeType: 'image/jpeg', hash: 'sha256:sunset' };
const harbourInfo = { size: 7, mimeType: 'image/png', hash: 'sha256:harbour', fileName: 'harbour.png', width: 640 };
const notesInfo = { size: 3, mimeType: 'application/pdf', hash: 'sha256:notes', fileName: 'notes.pdf' };

chain('a File@2 library moves to File@3 by upgrade; uploads name the file and size the image', [
  release(2),
  project('gallery'),
  table('photos', obj({ title: str, photo: { $ref: 'builtin:File' } })),
  put('photos', 'sunset', { title: 'Sunset', photo: { fileId: 'sunset-photo' } }),
  upload('photos', 'sunset', 'sunset-photo', { ...sunsetInfo, fileName: 'sunset.jpg', width: 800, height: 600 }),
  see(draft(), 'photos', 'sunset', { title: 'Sunset', photo: uploadedPhoto('sunset-photo', sunsetInfo) }),
  commit({ label: 'before-upgrade' }),
  release(3),
  refused('upgrade_required', fileVersionDiffers, put('photos', 'harbour', { title: 'Harbour' })),
  upgrade(),
  see(draft(), 'photos', 'sunset', {
    title: 'Sunset',
    photo: uploadedPhoto('sunset-photo', { ...blankFile, ...sunsetInfo }),
  }),
  put('photos', 'harbour', { title: 'Harbour', photo: { fileId: 'harbour-photo', fileName: 'mine.png', width: 9 } }),
  see(draft(), 'photos', 'harbour', {
    title: 'Harbour',
    photo: { fileId: 'harbour-photo', status: 'pending', url: '', ...blankFile },
  }),
  upload('photos', 'harbour', 'harbour-photo', { ...harbourInfo, height: 480 }),
  see(draft(), 'photos', 'harbour', {
    title: 'Harbour',
    photo: uploadedPhoto('harbour-photo', { ...harbourInfo, height: 480 }),
  }),
  put('photos', 'notes', { title: 'Notes', photo: { fileId: 'notes-pdf' } }),
  upload('photos', 'notes', 'notes-pdf', notesInfo),
  see(draft(), 'photos', 'notes', {
    title: 'Notes',
    photo: uploadedPhoto('notes-pdf', { ...notesInfo, width: 0, height: 0 }),
  }),
  see(rev('before-upgrade'), 'photos', 'sunset', { title: 'Sunset', photo: uploadedPhoto('sunset-photo', sunsetInfo) }),
]);
