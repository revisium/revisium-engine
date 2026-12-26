// The module gate (`pnpm run check:structure`, tools/structure.ts): dependency-cruiser rules generated from
// tools/modules.json. The manifest lists the groups (lowest first), the entries, and each module: its group, the modules
// it may import (`allow`, by name), and its files, either one by one (`files`, paths under src/) or as a folder (`dir`).
// A module with a folder is imported only through its index.ts. Known violations are in
// .dependency-cruiser-known-violations.json; that list only shrinks (tools/structure.ts). Paths in the manifest are
// under src/.
const { existsSync, readdirSync, statSync } = require('node:fs');
const { join } = require('node:path');
const { groups, entries, suiteEntries, modules } = require('./tools/modules.json');

const SRC = join(__dirname, 'src');
const SOURCE = /\.[cm]?ts$/; // the build's source files: .ts, .mts, .cts
const names = Object.keys(modules);
const escape = (path) => path.replace(/[.\/]/g, (c) => `\\${c}`);
const exact = (path) => `^src/${escape(path)}$`;
const pathsOf = (name) => {
  const m = modules[name];
  return [...(m.files ?? []).map(exact), ...(m.dir ? [`^src/${escape(m.dir)}/`] : [])];
};
const inGroup = (group) => names.filter((n) => modules[n].group === group);
const rank = (name) => groups.indexOf(modules[name].group);
const ENTRIES = entries.map(exact);

// The manifest is refused when a module names an unknown group or module, uses a wildcard, lists a module of a higher
// group, or the lists form a cycle.
const checked = new Set();
const walk = (name, trail) => {
  if (trail.includes(name)) throw new Error(`modules.json: cycle ${[...trail, name].join(' > ')}`);
  if (checked.has(name)) return;
  const m = modules[name];
  if (m.group !== undefined && rank(name) < 0) throw new Error(`modules.json: ${name} has unknown group ${m.group}`);
  for (const other of m.allow) {
    if (!modules[other]) throw new Error(`modules.json: ${name} lists unknown ${other}`);
    if (rank(name) >= 0 && rank(other) > rank(name)) {
      throw new Error(`modules.json: ${name} (${m.group}) lists ${other} (${modules[other].group})`);
    }
    walk(other, [...trail, name]);
  }
  checked.add(name);
};
names.forEach((n) => walk(n, []));

// Every path the manifest names exists, and every source file under src/ has exactly one module.
for (const n of names) {
  for (const f of modules[n].files ?? []) {
    if (!existsSync(join(SRC, f)) || !statSync(join(SRC, f)).isFile()) {
      throw new Error(`modules.json: ${n} lists ${f}, no such file`);
    }
  }
  const dir = modules[n].dir;
  if (dir && !(existsSync(join(SRC, dir)) && statSync(join(SRC, dir)).isDirectory())) {
    throw new Error(`modules.json: ${n} has dir ${dir}, no such folder`);
  }
}
const sources = readdirSync(SRC, { recursive: true, withFileTypes: true })
  .filter((f) => f.isFile() && SOURCE.test(f.name))
  .map((f) => `src/${join(f.parentPath, f.name).slice(SRC.length + 1)}`);
for (const file of sources) {
  const owners = names.filter((n) => pathsOf(n).some((p) => new RegExp(p).test(file)));
  if (owners.length === 0) throw new Error(`modules.json: ${file} is in no module (unassigned-file)`);
  if (owners.length > 1) throw new Error(`modules.json: ${file} is in more than one module: ${owners.join(', ')}`);
}

const onlyItsList = names.map((n) => ({
  name: `${n}-imports-only-its-list`,
  severity: 'error',
  from: { path: pathsOf(n) },
  to: { path: names.filter((m) => m !== n && !modules[n].allow.includes(m)).flatMap(pathsOf) },
}));
const neverHigher = groups.slice(0, -1).map((group, i) => ({
  name: `${group}-never-imports-a-higher-group`,
  severity: 'error',
  from: { path: inGroup(group).flatMap(pathsOf) },
  to: { path: groups.slice(i + 1).flatMap(inGroup).flatMap(pathsOf) },
}));
const throughTheEntry = names
  .filter((n) => modules[n].dir)
  .map((n) => {
    const dir = `^src/${escape(modules[n].dir)}/`;
    return {
      name: 'only-through-the-entry',
      severity: 'error',
      from: { pathNot: dir },
      to: { path: dir, pathNot: `${dir}index\\.ts$` },
    };
  });
// The folder layers of the base until its files move into group folders: api → features → jobs → store, with contract/
// and kit/ leaves every layer may import; a file at the root of src/engine may import anything, and api, features and
// jobs may import it, store, contract and kit may not.
const LAYERS = ['store', 'jobs', 'features', 'api'];
const layer = (l) => `^src/engine/${l}/`;
const ROOT_FILE = '^src/engine/[^/]+$';
const layers = existsSync(join(SRC, 'engine/store'))
  ? [
      ...LAYERS.slice(0, -1).map((l, i) => ({
        name: 'layers-never-import-upward',
        severity: 'error',
        from: { path: layer(l) },
        to: { path: [...LAYERS.slice(i + 1).map(layer), ...(l === 'store' ? [ROOT_FILE] : [])] },
      })),
      {
        name: 'layers-never-import-upward',
        severity: 'error',
        from: { path: [layer('contract'), layer('kit')] },
        to: { path: [...LAYERS.map(layer), ROOT_FILE] },
      },
    ]
  : [];

module.exports = {
  forbidden: [
    { name: 'no-cycle', severity: 'error', from: {}, to: { circular: true } },
    { name: 'not-resolved', severity: 'error', from: {}, to: { couldNotResolve: true } },
    ...neverHigher,
    ...onlyItsList,
    ...throughTheEntry,
    ...layers,
    // Anything outside src/ (a suite, or a helper a suite reaches) enters src/ only through a suite entry.
    {
      name: 'suites-use-the-public-entry',
      severity: 'error',
      from: { pathNot: '^src/' },
      to: { path: '^src/', pathNot: suiteEntries.map(exact) },
    },
    {
      name: 'not-reachable-from-an-entry',
      severity: 'error',
      from: { path: ENTRIES },
      to: { path: '^src/.+\\.[cm]?ts$', pathNot: ENTRIES, reachable: false },
    },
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
