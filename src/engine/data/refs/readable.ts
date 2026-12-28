import { createHash } from 'node:crypto';
import type { Node } from '../../foundation/schema-model/index.ts';
import type { Ctx } from '../../runtime/plugin-host/index.ts';
import { fieldsOf } from './addresses.ts';
import type { Edges } from './edges.ts';

type Shown = { data: unknown; version?: string };

const digest = (x: unknown) => createHash('md5').update(JSON.stringify(x)).digest('hex').slice(0, 8);

// Every reference shows the id its row has at ctx.p; the version also covers those ids, so a checked write is refused
// when any of them now names another row.
export async function readable<R extends Shown>(edges: Edges, ctx: Ctx, ns: Node[], rows: R[]): Promise<R[]> {
  if (!edges.edgesOf(ns).length) {
    return rows;
  }
  const uids = new Set<string>();
  for (const r of rows) {
    edges.each(ns, r.data, (v) => uids.add(v));
  }
  const names = await namesAt(
    ctx,
    [...uids],
    edges.edgesOf(ns).some((e) => e.of),
  );
  return rows.map((r) => {
    const shown: string[] = [];
    const show = (v: string): string => {
      const name = names.get(v) ?? v;
      shown.push(name);
      return name;
    };
    return withShown(r, edges.each(ns, r.data, show, show), shown);
  });
}

async function namesAt(ctx: Ctx, uids: string[], withFieldReferences: boolean) {
  const rows = (await ctx.store.names(uids)).map((n): [string, string] => [n.uid, n.id]);
  const tables = (await ctx.tables()).map((t): [string, string] => [t.uid, t.name]);
  const fields = withFieldReferences ? await fieldsOf(ctx, await ctx.tables()) : [];
  return new Map<string, string>([...rows, ...tables, ...fields.map((f): [string, string] => [f.addr, f.path])]);
}

function withShown<R extends Shown>(r: R, data: unknown, shown: string[]): R {
  if (!r.version) {
    return { ...r, data };
  }

  return { ...r, data, version: `${r.version}.${digest(shown)}` };
}
