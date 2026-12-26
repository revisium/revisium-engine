// The module gate (`pnpm run check:structure`): dependency-cruiser rules generated from tools/modules.json.
// The manifest lists the groups (lowest first), the entries, and each module: its group, the modules it may import
// (`allow`, `*` for any), and its files, either one by one (`files`, paths under src/) or as a folder (`dir`). A module
// with a folder is imported only through its index.ts. Known violations are in .dependency-cruiser-known-violations.json;
// that list only shrinks. Paths in the manifest are under src/.
const { groups, entries, suiteEntries, modules } = require('./tools/modules.json');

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

// The manifest is refused when a module names an unknown group or module, lists a module of a higher group, or the
// lists form a cycle.
const checked = new Set();
const walk = (name, trail) => {
  if (trail.includes(name)) throw new Error(`modules.json: cycle ${[...trail, name].join(' > ')}`);
  if (checked.has(name)) return;
  const m = modules[name];
  if (m.group !== undefined && rank(name) < 0) throw new Error(`modules.json: ${name} has unknown group ${m.group}`);
  for (const other of m.allow.filter((a) => a !== '*')) {
    if (!modules[other]) throw new Error(`modules.json: ${name} lists unknown ${other}`);
    if (rank(name) >= 0 && rank(other) > rank(name)) {
      throw new Error(`modules.json: ${name} (${m.group}) lists ${other} (${modules[other].group})`);
    }
    walk(other, [...trail, name]);
  }
  checked.add(name);
};
names.forEach((n) => walk(n, []));

const onlyItsList = names
  .filter((n) => !modules[n].allow.includes('*'))
  .map((n) => ({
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

module.exports = {
  forbidden: [
    { name: 'no-cycle', severity: 'error', from: {}, to: { circular: true } },
    { name: 'not-resolved', severity: 'error', from: {}, to: { couldNotResolve: true } },
    ...neverHigher,
    ...onlyItsList,
    ...throughTheEntry,
    {
      name: 'suites-use-the-public-entry',
      severity: 'error',
      from: { path: '^test/' },
      to: { path: '^src/', pathNot: suiteEntries.map(exact) },
    },
    {
      name: 'not-reachable-from-an-entry',
      severity: 'error',
      from: { path: ENTRIES },
      to: { path: '^src/.+\\.ts$', pathNot: ENTRIES, reachable: false },
    },
    {
      name: 'unassigned-file',
      severity: 'error',
      from: {},
      to: { path: '^src/.+\\.ts$', pathNot: names.flatMap(pathsOf) },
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
