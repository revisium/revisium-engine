// The module gate (`pnpm run check:structure`): dependency-cruiser over src/ and test/. The groups, lowest first, are
// the folders of src/engine/: foundation, versioning, runtime, data, operations, api; a module is a folder
// src/engine/<group>/<module>/ (api: src/engine/api/), or the files below outside the base. A module imports its own
// files and the modules of its list, and a group never imports a higher group.
const { globSync } = require('node:fs');

// Each module's folder or files.
const rowData = '^src/engine/foundation/row-data/';
const types = '^src/engine/foundation/types/';
const schemaModel = '^src/engine/foundation/schema-model/';
const db = '^src/engine/foundation/db/';
const callContext = '^src/engine/versioning/call-context/';
const versions = '^src/engine/versioning/versions/';
const fieldSql = '^src/engine/versioning/field-sql/';
const branches = '^src/engine/versioning/branches/';
const jobs = '^src/engine/runtime/jobs/';
const pluginHost = '^src/engine/runtime/plugin-host/';
const draftStates = '^src/engine/runtime/draft-states/';
const generations = '^src/engine/runtime/generations/';
const tables = '^src/engine/data/tables/';
const refs = '^src/engine/data/refs/';
const indexes = '^src/engine/data/indexes/';
const reads = '^src/engine/data/reads/';
const rows = '^src/engine/data/rows/';
const recompute = '^src/engine/data/recompute/';
const migrations = '^src/engine/operations/migrations/';
const changes = '^src/engine/operations/changes/';
const partial = '^src/engine/operations/partial/';
const merge = '^src/engine/operations/merge/';
const retention = '^src/engine/operations/retention/';
const drafts = '^src/engine/operations/drafts/';
const packages = '^src/engine/operations/packages/';
const api = '^src/engine/api/';
const contract = '^src/extensions/contract\\.ts$';
const pluginLinks = '^src/extensions/plugins/links/';
const pluginFormulas = '^src/extensions/plugins/formulas/';
const pluginFiles = '^src/extensions/plugins/files/';
const pluginFilesDomain = '^src/extensions/plugins/files/file/';
const pluginSystem = '^src/extensions/plugins/system/';
const schemaBuilder = '^src/schema-builder/';
const audit = '^src/extensions/audit/';
const rootFile = '^src/index\\.ts$';

const outside = [contract, pluginLinks, pluginFormulas, pluginFiles, pluginSystem, schemaBuilder, audit, rootFile];
// Every module: a file in none is refused.
const modules = [
  rowData,
  types,
  schemaModel,
  db,
  callContext,
  versions,
  fieldSql,
  branches,
  jobs,
  pluginHost,
  draftStates,
  generations,
  tables,
  refs,
  indexes,
  reads,
  rows,
  recompute,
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
const entries = [rootFile, contract]; // the package entries, where every file is reached from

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
    // A module's unit tests, in its __tests__/ folder, are run by the suite, not reached from an entry.
    error(
      'not-reachable-from-an-entry',
      { path: entries },
      { path: '^src/', pathNot: [...entries, '/__tests__/'], reachable: false },
    ),
    error('no-import-of-tests', { pathNot: '/__tests__/' }, { path: '/__tests__/' }),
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
    only('row-data', rowData, [types]),
    only('types', types, []),
    only('schema-model', schemaModel, [rowData, types]),
    only('db', db, [types]),
    only('call-context', callContext, [db, types]),
    only('versions', versions, [db, callContext, rowData, types]),
    only('field-sql', fieldSql, [schemaModel, types]),
    only('branches', branches, [db, callContext, versions, types]),
    only('jobs', jobs, [db, callContext, branches, types, rowData, versions]),
    only('plugin-host', pluginHost, [db, rowData, schemaModel, callContext, versions, branches, jobs, types]),
    only('draft-states', draftStates, [db, callContext, branches, jobs, types, versions, pluginHost]),
    only('generations', generations, [db, rowData, callContext, versions, branches, jobs, pluginHost, types]),
    only('tables', tables, [db, rowData, schemaModel, callContext, versions, branches, pluginHost, types, draftStates]),
    only('refs', refs, [db, rowData, schemaModel, versions, fieldSql, tables, pluginHost, types]),
    only('indexes', indexes, [
      db,
      rowData,
      schemaModel,
      versions,
      fieldSql,
      branches,
      jobs,
      pluginHost,
      tables,
      refs,
      types,
    ]),
    only('reads', reads, [db, rowData, schemaModel, versions, fieldSql, pluginHost, tables, refs, indexes, types]),
    only('rows', rows, [
      db,
      rowData,
      schemaModel,
      callContext,
      versions,
      branches,
      jobs,
      pluginHost,
      draftStates,
      generations,
      tables,
      refs,
      reads,
      types,
      indexes,
    ]),
    only('recompute', recompute, [
      db,
      rowData,
      schemaModel,
      versions,
      branches,
      pluginHost,
      draftStates,
      generations,
      tables,
      refs,
      rows,
      types,
    ]),
    only('migrations', migrations, [
      db,
      rowData,
      schemaModel,
      callContext,
      versions,
      branches,
      jobs,
      pluginHost,
      draftStates,
      generations,
      tables,
      refs,
      indexes,
      reads,
      rows,
      recompute,
      types,
    ]),
    only('changes', changes, [
      db,
      rowData,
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
      rowData,
      schemaModel,
      callContext,
      versions,
      branches,
      pluginHost,
      draftStates,
      tables,
      refs,
      rows,
      changes,
      types,
    ]),
    only('merge', merge, [
      db,
      rowData,
      schemaModel,
      callContext,
      versions,
      branches,
      jobs,
      pluginHost,
      draftStates,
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
      rowData,
      callContext,
      versions,
      branches,
      jobs,
      generations,
      merge,
      types,
      draftStates,
      pluginHost,
      indexes,
    ]),
    only('drafts', drafts, [
      db,
      rowData,
      callContext,
      versions,
      branches,
      jobs,
      pluginHost,
      draftStates,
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
      rowData,
      schemaModel,
      callContext,
      versions,
      branches,
      jobs,
      pluginHost,
      draftStates,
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
      rowData,
      types,
      schemaModel,
      db,
      callContext,
      versions,
      branches,
      jobs,
      pluginHost,
      draftStates,
      generations,
      tables,
      refs,
      indexes,
      reads,
      rows,
      recompute,
      migrations,
      changes,
      partial,
      merge,
      retention,
      drafts,
      packages,
    ]),
    only('contract', contract, [rowData, schemaModel, pluginHost, versions, types, callContext, db]),
    only('plugin-links', pluginLinks, [contract, types]),
    only('plugin-formulas', pluginFormulas, [contract, types]),
    only('plugin-files', pluginFiles, [contract]),
    // What a file is knows neither the contract nor SQL.
    only('plugin-files-domain', pluginFilesDomain, []),
    only('plugin-system', pluginSystem, [contract, types]),
    only('schema-builder', schemaBuilder, [types]),
    only('audit', audit, [contract, types]),
    only('root', rootFile, [
      types,
      api,
      contract,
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
