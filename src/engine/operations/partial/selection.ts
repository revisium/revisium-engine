import { EngineError, type Path, type Select } from '../../foundation/types/index.ts';
import { pathChecked } from '../../foundation/row-data/index.ts';

// A resolved selection: table uid, row uid (absent = the whole table), field path.
export type Item = { t: string; u?: string; path?: Path };

type Resolvers = { table: (name: string) => string | undefined; row: (t: string, id: string) => string | undefined };

// The one selection resolver of partial commits, change sets and merge: names and ids to items, other properties kept.
// Not found: refused when `strict`, else left out.
export function items<S extends Select>(select: S[], find: Resolvers, strict = true) {
  return select.flatMap((s) => itemOf(s, find, strict));
}

function itemOf<S extends Select>({ table: name, id, path, ...rest }: S, find: Resolvers, strict: boolean) {
  if (path !== undefined) {
    pathChecked(path);
  }

  const t = find.table(name);
  const u = t && id !== undefined ? find.row(t, id) : undefined;
  const gone = !t || (id !== undefined && !u);
  if (gone && strict) {
    throw new EngineError('not_found', t ? `no Draft change: ${name}/${id}` : `no such table: ${name}`);
  }

  if (gone) {
    return [];
  }

  return [itemWith(rest, t, u, path)];
}

function itemWith<R extends object>(rest: R, t: string, u: string | undefined, path: Path | undefined) {
  const item: Item = { ...rest, t };
  if (u) {
    item.u = u;
  }

  if (path?.length) {
    item.path = path;
  }

  return item as Item & R;
}
