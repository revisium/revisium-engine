import { EngineError } from '../../../engine/foundation/types/index.ts';
import type { Ctx, Table } from '../../contract.ts';

export async function tableNamed(ctx: Ctx, name: string): Promise<Table> {
  const table = (await ctx.tables()).find((t) => t.name === name);

  if (!table) {
    throw new EngineError('not_found', `no such table: ${name}`);
  }

  return table;
}
