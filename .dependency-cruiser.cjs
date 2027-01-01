// The module gate (`pnpm run check:structure`): dependency-cruiser over src/ and test/. The groups, lowest first, are
// the folders of src/engine/: foundation, versioning, runtime, data, operations, api; a module is a folder
// src/engine/<group>/<module>/ (api: src/engine/api/), or the files below outside the base. A module imports its own
// files and the modules of its list, and a group never imports a higher group.
const { globSync } = require('node:fs');

// Each module's folder or files.
const kit = '^src/engine/foundation/kit/';
const types = '^src/engine/foundation/types/';
const schemaModel = '^src/engine/foundation/schema-model/';
const db = '^src/engine/foundation/db/';
const calls = '^src/engine/versioning/calls/';
const versions = '^src/engine/versioning/versions/';
const keys = '^src/engine/versioning/keys/';
const branches = '^src/engine/versioning/branches/';
const jobs = '^src/engine/runtime/jobs/';
const pluginHost = '^src/engine/runtime/plugin-host/';
const draftGuard = '^src/engine/runtime/draft-guard/';
const generations = '^src/engine/runtime/generations/';
const tables = '^src/engine/data/tables/';
const refs = '^src/engine/data/refs/';
const indexes = '^src/engine/data/indexes/';
const reads = '^src/engine/data/reads/';
const rows = '^src/engine/data/rows/';
const derive = '^src/engine/data/derive/';
const migrations = '^src/engine/operations/migrations/';
const changes = '^src/engine/operations/changes/';
const partial = '^src/engine/operations/partial/';
const merge = '^src/engine/operations/merge/';
const retention = '^src/engine/operations/retention/';
const drafts = '^src/engine/operations/drafts/';
const packages = '^src/engine/operations/packages/';
const api = '^src/engine/api/';
const authoring = '^src/extensions/plugins/authoring\\.ts$';
const pluginLinks = '^src/extensions/plugins/links/';
const pluginFormulas = '^src/extensions/plugins/formulas/';
const pluginFiles = '^src/extensions/plugins/files/';
const pluginSystem = '^src/extensions/plugins/system/';
const schemaBuilder = '^src/schema-builder/';
const audit = '^src/extensions/audit/';
const rootFile = '^src/index\\.ts$';

const outside = [authoring, pluginLinks, pluginFormulas, pluginFiles, pluginSystem, schemaBuilder, audit, rootFile];
// Every module: a file in none is refused.
const modules = [
  kit,
  types,
  schemaModel,
  db,
  calls,
  versions,
  keys,
  branches,
  jobs,
  pluginHost,
  draftGuard,
  generations,
  tables,
  refs,
  indexes,
  reads,
  rows,
  derive,
  migrations,
  changes,
  partial,
  merge,
  retention,
  drafts,
  packages,
  api,
  ...outside,
];
const entries = [rootFile, authoring]; // the package entries, where every file is reached from

const error = (name, from, to) => ({ name, severity: 'error', from, to });
const only = (name, files, list) =>
  error(`${name}-imports-only-its-list`, { path: files }, { path: '^src/', pathNot: [files, ...list] });
const never = (group, files, higher) =>
  error(`${group}-never-imports-a-higher-group`, { path: files }, { path: higher });
const group = (names) => `^src/engine/(${names})/`;

// Module folders src/engine/<group>/<module>/ with an entry (index.ts): other modules import only the entry.
const withEntry = globSync('src/engine/*/*/index.ts', { cwd: __dirname }).map((f) => f.split('/')[3]);
const pastEntry = `^src/engine/[^/]+/(${withEntry.join('|')})/(?!index\\.ts$)`;
const onlyThroughTheEntry = withEntry.length
  ? [
      error(
        'only-through-the-entry',
        { path: '^src/engine/[^/]+/([^/]+)/' },
        { path: pastEntry, pathNot: '^src/engine/[^/]+/$1/' },
      ),
      error('only-through-the-entry', { pathNot: '^src/engine/[^/]+/[^/]+/' }, { path: pastEntry }),
    ]
  : [];
// The same outside the base, for the folders of a plugin, the builder and audit that have an entry.
const outsideWithEntry = globSync(
  ['src/extensions/plugins/*/index.ts', 'src/schema-builder/index.ts', 'src/extensions/audit/index.ts'],
  { cwd: __dirname },
).map((f) => f.slice('src/'.length, -'/index.ts'.length));
const outsideFolder = '^src/(extensions/plugins/[^/]+|schema-builder|extensions/audit)/';
const pastOutsideEntry = `^src/(${outsideWithEntry.join('|')})/(?!index\\.ts$)`;
const outsideThroughTheEntry = outsideWithEntry.length
  ? [
      error('only-through-the-entry', { path: outsideFolder }, { path: pastOutsideEntry, pathNot: '^src/$1/' }),
      error('only-through-the-entry', { pathNot: outsideFolder }, { path: pastOutsideEntry }),
    ]
  : [];

module.exports = {
  forbidden: [
    error('no-cycle', {}, { circular: true }),
    error('not-resolved', {}, { couldNotResolve: true }),
    error('no-orphans', { orphan: true, path: '^src/' }, {}),
    error('in-no-module', { path: '^src/', pathNot: modules }, {}),
    // A unit test beside its module's code is run by the suite, not reached from an entry.
    error(
      'not-reachable-from-an-entry',
      { path: entries },
      { path: '^src/', pathNot: [...entries, '\\.test(-d)?\\.ts$'], reachable: false },
    ),
    // Anything outside src/ (a suite, a bench, a helper a suite reaches) enters src/ only through the package entries.
    error('suites-use-the-public-entry', { pathNot: '^src/' }, { path: '^src/', pathNot: entries }),
    // The database packages only in a store/ folder; their types anywhere.
    error(
      'drivers-only-in-store',
      { path: '^src/', pathNot: '/store/' },
      { path: '/node_modules/(pg|sql-template-tag)/', dependencyTypesNot: ['type-only'] },
    ),
    never('foundation', group('foundation'), group('versioning|runtime|data|operations|api')),
    never('versioning', group('versioning'), group('runtime|data|operations|api')),
    never('runtime', group('runtime'), group('data|operations|api')),
    never('data', group('data'), group('operations|api')),
    never('operations', group('operations'), group('api')),
    only('kit', kit, [types]),
    only('types', types, []),
    only('schema-model', schemaModel, [kit, types]),
    only('db', db, [types]),
    only('calls', calls, [db, types]),
    only('versions', versions, [db, calls, kit, types]),
    only('keys', keys, [schemaModel, types]),
    only('branches', branches, [db, calls, versions, types]),
    only('jobs', jobs, [db, calls, branches, types, kit, versions]),
    only('plugin-host', pluginHost, [db, kit, schemaModel, calls, versions, branches, jobs, types]),
    only('draft-guard', draftGuard, [db, calls, branches, jobs, types, versions, pluginHost]),
    only('generations', generations, [db, kit, calls, versions, branches, jobs, pluginHost, types]),
    only('tables', tables, [db, kit, schemaModel, calls, versions, branches, pluginHost, types, draftGuard]),
    only('refs', refs, [db, kit, schemaModel, versions, keys, tables, pluginHost, types]),
    only('indexes', indexes, [db, kit, schemaModel, versions, keys, branches, jobs, pluginHost, tables, refs, types]),
    only('reads', reads, [db, kit, schemaModel, versions, keys, pluginHost, tables, refs, indexes, types]),
    only('rows', rows, [
      db,
      kit,
      schemaModel,
      calls,
      versions,
      branches,
      jobs,
      pluginHost,
      draftGuard,
      generations,
      tables,
      refs,
      reads,
      types,
      indexes,
    ]),
    only('derive', derive, [
      db,
      kit,
      schemaModel,
      versions,
      branches,
      pluginHost,
      draftGuard,
      generations,
      tables,
      refs,
      rows,
      types,
    ]),
    only('migrations', migrations, [
      db,
      kit,
      schemaModel,
      calls,
      versions,
      branches,
      jobs,
      pluginHost,
      draftGuard,
      generations,
      tables,
      refs,
      indexes,
      reads,
      rows,
      derive,
      types,
    ]),
    only('changes', changes, [
      db,
      kit,
      schemaModel,
      versions,
      branches,
      pluginHost,
      tables,
      refs,
      reads,
      migrations,
      types,
    ]),
    only('partial', partial, [
      db,
      kit,
      schemaModel,
      calls,
      versions,
      branches,
      pluginHost,
      draftGuard,
      tables,
      refs,
      rows,
      changes,
      types,
    ]),
    only('merge', merge, [
      db,
      kit,
      schemaModel,
      calls,
      versions,
      branches,
      jobs,
      pluginHost,
      draftGuard,
      tables,
      refs,
      rows,
      migrations,
      changes,
      partial,
      types,
      generations,
    ]),
    only('retention', retention, [
      db,
      kit,
      calls,
      versions,
      branches,
      jobs,
      generations,
      merge,
      types,
      draftGuard,
      pluginHost,
      indexes,
    ]),
    only('drafts', drafts, [
      db,
      kit,
      calls,
      versions,
      branches,
      jobs,
      pluginHost,
      draftGuard,
      tables,
      changes,
      partial,
      retention,
      types,
      generations,
      indexes,
      refs,
      rows,
      merge,
    ]),
    only('packages', packages, [
      db,
      kit,
      schemaModel,
      calls,
      versions,
      branches,
      jobs,
      pluginHost,
      draftGuard,
      generations,
      tables,
      refs,
      indexes,
      reads,
      rows,
      migrations,
      types,
    ]),
    only('api', api, [
      kit,
      types,
      schemaModel,
      db,
      calls,
      versions,
      branches,
      jobs,
      pluginHost,
      draftGuard,
      generations,
      tables,
      refs,
      indexes,
      reads,
      rows,
      derive,
      migrations,
      changes,
      partial,
      merge,
      retention,
      drafts,
      packages,
    ]),
    only('authoring', authoring, [kit, schemaModel, pluginHost, versions, types, calls, db]),
    only('plugin-links', pluginLinks, [authoring, types]),
    only('plugin-formulas', pluginFormulas, [authoring, types]),
    only('plugin-files', pluginFiles, [authoring, types]),
    only('plugin-system', pluginSystem, [authoring, types]),
    only('schema-builder', schemaBuilder, [types]),
    only('audit', audit, [authoring, types]),
    only('root', rootFile, [
      types,
      api,
      authoring,
      pluginLinks,
      pluginFormulas,
      pluginFiles,
      pluginSystem,
      schemaBuilder,
      audit,
    ]),
    ...onlyThroughTheEntry,
    // api is a group of one module, src/engine/api/: the root imports only its entry.
    error('only-through-the-entry', { pathNot: api }, { path: `${api}(?!index\\.ts$)` }),
    ...outsideThroughTheEntry,
    // The formulas plugin's entry is formulas.ts: from outside its folder only it is imported.
    error('only-through-the-entry', { pathNot: pluginFormulas }, { path: `${pluginFormulas}(?!formulas\\.ts$)` }),
  ],
  options: {
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.json' },
    doNotFollow: { path: 'node_modules' },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['@revisium/source', 'import', 'node', 'default', 'types'],
    },
  },
};
