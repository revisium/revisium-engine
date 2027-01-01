import type { Ctx, Table } from '../../../contract.ts';

// The tables at a point: `key` names their versions; `link` is the target of a link field (null: a pair).
export type World = { ts: Table[]; key: string; link(table: string, path: string): string | null | undefined };

export async function worldOf(ctx: Ctx): Promise<World> {
  const [ts, es] = await Promise.all([ctx.tables(), ctx.refs.edges()]);

  return {
    ts,
    key: ts.map((t) => `${t.name}:${t.version}`).join(),
    link: (table, path) => es.find((e) => e.table === table && e.path === path)?.target,
  };
}

export function tableOf(w: World, name: string): Table {
  return w.ts.find((t) => t.name === name)!;
}
