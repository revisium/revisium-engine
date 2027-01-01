import type { Written } from '../../../foundation/types/index.ts';
import type { Node } from '../../../foundation/schema-model/index.ts';
import type { Ctx } from '../../../runtime/plugin-host/index.ts';
import { pending } from '../../../versioning/call-context/index.ts';
import { versionsOf } from '../../reads/index.ts';
import type { Uses } from '../types.ts';

// What a row write returns: the versions its rows of each table show now, and the recomputes it started.
type Done = { t: { name: string; nodes: Node[] }; rows: { id: string; uid?: string }[] }[];

// `named`: each item names its table (a batch's).
export async function written(engine: Pick<Uses, 'plugins' | 'edges' | 'ctxOf'>, ctx: Ctx, parts: Done, named = false) {
  const items = [];
  for (const { t, rows } of parts) {
    const versions = await versionsOf(
      engine,
      ctx,
      t.nodes,
      rows.map((r) => r.uid!),
    );
    for (const [i, r] of rows.entries()) {
      items.push(item(named ? t.name : undefined, r.id, versions[i]));
    }
  }

  return { items, ...pending() };
}

function item(table: string | undefined, id: string, version: string) {
  if (table === undefined) {
    return { id, version };
  }

  return { table, id, version };
}

export const one = ({ items: [r], ...rest }: { items: { version: string }[]; pending?: string[] }): Written => ({
  version: r.version,
  ...rest,
});
