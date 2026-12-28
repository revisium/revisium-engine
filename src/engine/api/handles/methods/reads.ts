import type { At, FindOptions, Paging, Query, SearchOptions } from '../../../foundation/types/index.ts';
import {
  VALUE_FIELDS,
  checked,
  count,
  findAt,
  get,
  list,
  query,
  searchAt,
  type Count,
} from '../../../data/reads/index.ts';
import type { Scoped } from '../types.ts';

export function readMethods(own: Scoped) {
  return {
    get: (at: At, name: string, id: string) => get(own, at, name, id),
    list: (at: At, name: string, o?: Paging) => list(own, at, name, o),
    query: (at: At, name: string, q: Query = {}) => query(own, at, name, checked(q)),
    count: (at: At, name: string, o: Count & Pick<Query, 'where'> = {}) => count(own, at, name, checked(o)),
    search: (at: At, text: string, o: SearchOptions = {}) => searchAt(own, at, text, o),
    find: (at: At, definition: string, o?: FindOptions) => findAt(own, at, definition, o && checked(o, VALUE_FIELDS)),
  };
}
