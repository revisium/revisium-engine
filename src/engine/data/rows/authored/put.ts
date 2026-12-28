import { EngineError, type PutExpect, type Row } from '../../../foundation/types/types.ts';
import type { Scope } from '../../../foundation/db/index.ts';
import type { Ctx } from '../../../runtime/plugin-host/index.ts';
import { LIST, type Uses } from '../types.ts';
import { writeAuthored } from './authored.ts';
import { expect } from './expect.ts';
import { draftWrite } from './transaction.ts';
import { written } from './written.ts';

export type Puts = { branch: string; op: 'put' | 'putMany'; name: string; rows: (Row & PutExpect)[] };

// put and putMany: rows by id, each checked at its expected version first. A create-only row (`expect: null`) needs no
// exclusive lock: of two creates at once, the second's insert is refused (conflict).
export function writeRows(engine: Uses, s: Scope, { branch, op, name, rows }: Puts) {
  const checked = rows.some((r) => r.expect !== undefined);
  const versioned = rows.some((r) => typeof r.expect === 'string');
  const change = async (ctx: Ctx) => {
    if (rows.length > LIST) {
      throw new EngineError('too_large', `more than ${LIST} rows: import is for that`);
    }
    if (checked) {
      await expect(engine, ctx, await engine.schemas.table(ctx.q, ctx.p, name), rows);
    }
    const out = await writeAuthored(engine, ctx, [{ table: name, rows: rows.map(({ expect: _, ...r }) => r) }]);

    return written(engine, ctx, out);
  };

  return draftWrite(engine, versioned)(s, branch, op, change);
}
