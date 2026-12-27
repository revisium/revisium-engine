import type pg from 'pg';
import { EngineError, type At, type HostOption, type SchemaInfo } from '../../foundation/types/types.ts';
import { DEFINITION, bundle } from '../../foundation/schema-model/definitions.ts';
import { snapshot, type Scope, type Stored } from '../../foundation/db/index.ts';
import { CATALOG, getRow } from '../../versioning/versions/index.ts';
import { catalog, tableRow } from './catalog.ts';
import { DEF, defId, listedByDefault } from './names.ts';
import type { Uses } from './types.ts';

type Reads = Pick<Uses, 'db' | 'schemas'>;

export const tablesAt = (db: pg.Pool, s: Scope, at: At, o: HostOption = {}) => {
  const listing = { host: o.host };
  return snapshot(db, s, at, async (q, p) =>
    (await catalog(q, p)).tables.map((r) => r.id).filter((name) => listedByDefault(name, listing)),
  );
};

export const schemaAt = ({ engine, s }: { engine: Reads; s: Scope }, at: At, name: string, bundled: boolean) =>
  snapshot(engine.db, s, at, async (q, p) => {
    const r = await tableRow(q, p, name);
    if (bundled) {
      return info(r, bundle(r.data.schema, await engine.schemas.refsAt(q, p)));
    }

    return info(r);
  });

export const definitionAt = ({ db, schemas }: Reads, s: Scope, at: At, name: string) =>
  snapshot(db, s, at, async (q, p) => {
    if (name in schemas.kinds) {
      return kindInfo([name, schemas.kinds[name]]);
    }
    const r = await getRow(q, p, CATALOG, defId(name));
    if (!r) {
      throw new EngineError('not_found', `no such definition: ${name}`);
    }

    return info(r);
  });

export const definitionsAt = ({ db, schemas }: Reads, s: Scope, at: At) =>
  snapshot(db, s, at, async (q, p) => [
    ...(await catalog(q, p)).defs.map((r) => info(r)),
    ...Object.entries(schemas.kinds).map(kindInfo),
  ]);

// A project definition shows its bare name; a table and a built-in show their ids.
const publicName = (id: string) => (id.startsWith(DEF) ? id.slice(DEF.length) : id);

const info = (r: Stored, schema = r.data.schema): SchemaInfo => ({
  name: publicName(r.id),
  schema,
  version: r.version,
});

// A kind is never saved: it is read with its version and parameters, for a form.
const kindInfo = ([name, k]: [string, any]): SchemaInfo => ({
  name,
  schema: { [DEFINITION]: { version: k.version, kind: true }, 'x-params': k.params },
  version: String(k.version),
});
