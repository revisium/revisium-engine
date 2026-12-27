import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { EngineError } from '../../../foundation/types/types.ts';
import type { Q, Stored } from '../../../foundation/db/index.ts';
import { version } from '../../../foundation/schema-model/definitions.ts';
import { ID, nodes } from '../../../foundation/schema-model/tree.ts';
import { BUILTIN, type Schemas } from '../../../data/tables/catalog.ts';
import { UUID } from '../../../data/reads/store/reads.ts';
import { lineKind } from '../format.ts';
import { everInLineage } from '../store/load.ts';
import { invalid } from './package.ts';
import type { Line, Matched } from './types.ts';

// The uid a package's uid takes in project `project`.
export const derived = (project: number, uid: string) =>
  createHash('md5')
    .update(`${project}:${uid}`)
    .digest('hex')
    .replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, '$1-$2-$3-$4-$5');

// Catalog lines: kind, name, a lowercase uid, an x-id on every node (an import never issues one).
export function checked(lines: Line[]) {
  for (const l of lines) {
    const valid = shaped(l) && nodes(l.schema).every((n) => n.schema[ID] !== undefined);
    if (!valid) {
      invalid(`catalog.ndjson: ${l.name}: a line needs kind, name, a lowercase uid and x-id on every node`, [
        { table: l.name },
      ]);
    }
  }

  return lines;
}

const shaped = (l: Line) =>
  typeof l.name === 'string' &&
  lineKind(l.name) === l.kind &&
  UUID.test(l.uid) &&
  l.schema &&
  typeof l.schema === 'object';

// Built-ins: the package's, the target's and the engine's are the same documents.
export function builtins(schemas: Schemas, lines: Line[], cat: Stored[]) {
  const ours = cat.filter((r) => r.id.startsWith(BUILTIN));
  const theirs = lines.filter((l) => l.kind === 'builtin');
  const differs = (r: Stored) =>
    !same(r.data.schema, theirs.find((l) => l.name === r.id)?.schema) ||
    version(r.data.schema) !== version(schemas.shipped[r.id]);
  const differing = [
    ...ours.filter(differs).map((r) => r.id),
    ...theirs.filter((l) => !ours.some((r) => r.id === l.name)).map((l) => l.name),
  ];
  if (differing.length) {
    throw new EngineError(
      'upgrade_required',
      `built-ins differ between the package, the project and the engine: ${differing.join(', ')}`,
      differing.map((table) => ({ table })),
    );
  }
}

// A name-matched document takes the target's x-id of the node at each JSON pointer: fields are recognised by place.
export function aligned(doc: object, target: object) {
  const s = structuredClone(doc);
  const ids = new Map(nodes(target).map((n) => [n.ptr, n.schema[ID]]));
  for (const n of nodes(s)) {
    if (ids.has(n.ptr)) {
      n.schema[ID] = ids.get(n.ptr);
    }
  }

  return s;
}

export type Into = { branch: number; project: number; cat: Stored[] };

// Package definitions and tables against the target's catalog: by derived uid (one the target deleted is refused), else
// by name among entries no package entry matched by uid, else new under the derived uid.
export async function match(q: Q, { branch, project, cat }: Into, lines: Line[]): Promise<Matched[]> {
  const uids = lines.map((l) => derived(project, l.uid));
  const ever = new Set(await everInLineage(q, uids, branch));
  const byUid = (u: string) => cat.find((r) => r.uid === u);
  const dead = lines.filter((_, i) => !byUid(uids[i]) && ever.has(uids[i]));
  if (dead.length) {
    throw new EngineError(
      'invalid_state',
      `deleted in the target, so not restored: ${dead.map((l) => l.name).join(', ')}`,
      dead.map((l) => ({ table: l.name })),
    );
  }

  const free = (r: Stored) => !uids.includes(r.uid);
  return lines.map((l, i) => {
    const own = byUid(uids[i]);
    const to = own ?? cat.find((r) => r.id === l.name && free(r));
    return { l, uid: to?.uid ?? uids[i], to, by: matchedBy(own, to) };
  });
}

function matchedBy(byUid: Stored | undefined, to: Stored | undefined) {
  if (byUid) {
    return 'uid' as const;
  }

  if (to) {
    return 'name' as const;
  }

  return undefined;
}
