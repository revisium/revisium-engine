// The module gate (`pnpm run check:structure`): dependency-cruiser over src/ and test/. The groups, lowest first:
// foundation, versioning, runtime, data, operations, api. A module is a set of files (below); it imports its own files
// and the modules of its list, and a group never imports a higher group. Until the files move into group folders the
// old layer folders keep their order too (store, jobs, features, api; contract and kit are leaves).
// Known violations: .dependency-cruiser-known-violations.json (`--ignore-known`); the list only shrinks
// (`--baseline --baseline-mode shrink-only`).
const { globSync } = require('node:fs');

// Each module's files.
const kit = '^src/(engine/kit/data|engine/kit/page|engine/contract/limits)\\.ts$';
const types = '^src/engine/contract/types\\.ts$';
const schemaModel = '^src/(engine/kit/tree|engine/kit/stored|engine/definitions)\\.ts$';
const db = '^src/(engine/store/tx|engine/store/locks|engine/contract/store)\\.ts$';
const calls = '^src/(engine/store/requests|engine/api/requests|engine/contract/facts)\\.ts$';
const versions = '^src/(engine/store/versions|engine/store/fragments)\\.ts$';
const branches = '^src/engine/store/branches\\.ts$';
const jobs =
  '^src/(engine/jobs/control|engine/jobs/worker|engine/jobs/steps|engine/store/jobs|engine/store/leases|engine/contract/jobs)\\.ts$';
const pluginHost = '^src/(engine/contract/plugin|engine/contract/storage|engine/api/owners)\\.ts$';
const draftGuard = '^src/engine/guards\\.ts$';
const generations = '^src/(engine/jobs/generation|engine/store/generation|engine/store/chunks)\\.ts$';
const tables = '^src/engine/features/schema/catalog\\.ts$';
const refs =
  '^src/(engine/features/refs/convert|engine/features/refs/edges|engine/features/refs/encode|engine/features/refs/integrity)\\.ts$';
const indexes = '^src/(engine/store/indexes|engine/features/schema/indexes)\\.ts$';
const reads =
  '^src/(engine/store/query|engine/store/search|engine/admission|engine/features/read/find|engine/features/read/rows|engine/features/refs/query|engine/store/reads)\\.ts$';
const rows =
  '^src/(engine/features/rows/write|engine/features/rows/authored|engine/features/rows/many|engine/rows|engine/kinds)\\.ts$';
const derive = '^src/engine/features/derive/dependants\\.ts$';
const migrations =
  '^src/(engine/features/migration/job|engine/features/migration/save|engine/store/transform|engine/document|engine/features/schema/ops)\\.ts$';
const changes = '^src/engine/diff\\.ts$';
const partial = '^src/(engine/partial|engine/store/partial|engine/changesets|engine/store/changesets)\\.ts$';
const merge = '^src/(engine/merge|engine/store/history)\\.ts$';
const retention = '^src/(engine/retention|engine/store/retention)\\.ts$';
const drafts = '^src/(engine/features/draft/commit|engine/features/draft/revert)\\.ts$';
const packages = '^src/(engine/export|engine/import|engine/store/package)\\.ts$';
const api = '^src/(engine/api/create|engine/api/context|engine/api/project|engine/api/admin)\\.ts$';
const authoring = '^src/plugins/authoring\\.ts$';
const pluginLinks = '^src/plugins/links/links\\.ts$';
const pluginFormulas = '^src/plugins/formulas/formulas\\.ts$';
const pluginFiles = '^src/(plugins/files/files|plugins/files/store/holds)\\.ts$';
const pluginSystem = '^src/plugins/system/system\\.ts$';
const schemaBuilder = '^src/schema/index\\.ts$';
const audit = '^src/(audit/audit|audit/store/edits|audit/store/journal|audit/store/reads)\\.ts$';
const rootFile = '^src/index\\.ts$';

const foundation = [kit, types, schemaModel, db];
const versioning = [calls, versions, branches];
const runtime = [jobs, pluginHost, draftGuard, generations];
const data = [tables, refs, indexes, reads, rows, derive];
const operations = [migrations, changes, partial, merge, retention, drafts, packages];
const outside = [authoring, pluginLinks, pluginFormulas, pluginFiles, pluginSystem, schemaBuilder, audit, rootFile];
const modules = [...foundation, ...versioning, ...runtime, ...data, ...operations, api, ...outside];
const entries = [rootFile, authoring]; // the package entries, where every file is reached from

const error = (name, from, to) => ({ name, severity: 'error', from, to });
const only = (name, files, list) =>
  error(`${name}-imports-only-its-list`, { path: files }, { path: '^src/', pathNot: [files, ...list] });
const never = (group, files, higher) =>
  error(`${group}-never-imports-a-higher-group`, { path: files }, { path: higher });
const layer = (name) => `^src/engine/${name}/`;
const rootLevel = '^src/engine/[^/]+\\.ts$';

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

module.exports = {
  forbidden: [
    error('no-cycle', {}, { circular: true }),
    error('not-resolved', {}, { couldNotResolve: true }),
    error('no-orphans', { orphan: true, path: '^src/' }, {}),
    error('in-no-module', { path: '^src/', pathNot: modules }, {}),
    error('not-reachable-from-an-entry', { path: entries }, { path: '^src/', pathNot: entries, reachable: false }),
    // Anything outside src/ (a suite, a bench, a helper a suite reaches) enters src/ only through the package entry.
    error('suites-use-the-public-entry', { pathNot: '^src/' }, { path: '^src/', pathNot: rootFile }),
    // The database packages only in a store/ folder; their types anywhere.
    error(
      'drivers-only-in-store',
      { path: '^src/', pathNot: '/store/' },
      { path: '/node_modules/(pg|sql-template-tag)/', dependencyTypesNot: ['type-only'] },
    ),
    never('foundation', foundation, [...versioning, ...runtime, ...data, ...operations, api]),
    never('versioning', versioning, [...runtime, ...data, ...operations, api]),
    never('runtime', runtime, [...data, ...operations, api]),
    never('data', data, [...operations, api]),
    never('operations', operations, [api]),
    only('kit', kit, []),
    only('types', types, []),
    only('schema-model', schemaModel, [kit, types]),
    only('db', db, [types]),
    only('calls', calls, [db, types]),
    only('versions', versions, [db, calls, kit, types]),
    only('branches', branches, [db, calls, versions, types]),
    only('jobs', jobs, [db, calls, branches, types, kit, versions]),
    only('plugin-host', pluginHost, [db, kit, schemaModel, versions, branches, jobs, types]),
    only('draft-guard', draftGuard, [db, calls, branches, jobs, types, versions, pluginHost]),
    only('generations', generations, [db, kit, calls, versions, branches, jobs, pluginHost, types]),
    only('tables', tables, [db, kit, schemaModel, calls, versions, branches, pluginHost, types, draftGuard]),
    only('refs', refs, [db, kit, schemaModel, versions, tables, pluginHost, types]),
    only('indexes', indexes, [db, kit, schemaModel, versions, branches, jobs, pluginHost, tables, refs, types]),
    only('reads', reads, [db, kit, schemaModel, versions, branches, pluginHost, tables, refs, indexes, types]),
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
      jobs,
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
    error(
      'layers-never-import-upward',
      { path: layer('store') },
      { path: [layer('jobs'), layer('features'), layer('api'), rootLevel] },
    ),
    error('layers-never-import-upward', { path: layer('jobs') }, { path: [layer('features'), layer('api')] }),
    error('layers-never-import-upward', { path: layer('features') }, { path: layer('api') }),
    error(
      'layers-never-import-upward',
      { path: [layer('contract'), layer('kit')] },
      { path: [layer('store'), layer('jobs'), layer('features'), layer('api'), rootLevel] },
    ),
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
