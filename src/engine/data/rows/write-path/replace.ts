import type { Put } from '../../../foundation/db/index.ts';
import type { Ctx } from '../../../runtime/plugin-host/index.ts';
import { verify } from './hooks.ts';
import { stage, writeCounted } from './stage.ts';
import type { ReplaceOpts, Replaced, Writer } from './types.ts';

// Stored rows of tables → their new form: all removals staged, then verified per table as one event (`staged`: the
// caller checks and verifies them later), then the other rows through `write`. Returns the rows removed and written,
// and the removal events staged for the caller. Every many-row change ends here (jobs, patch, patchMany, removeMany, a
// batch's removals).
export async function replace(writer: Writer, ctx: Ctx, parts: Replaced[], o: ReplaceOpts = {}) {
  const staged = !!o.staged;
  const removed = await stage(writer, ctx, parts.map(removalsOf), { together: true, decided: staged });
  if (!staged) {
    await verify(writer.plugins, ctx, removed.events);
  }
  let written = parts.reduce((n, x) => n + x.out.filter((r) => !r).length, 0);
  for (const { name, was, out } of parts) {
    if (out.some((r) => r)) {
      written += (await writeCounted(writer, ctx, [{ name, was, rows: out.filter((r): r is Put => !!r) }], o)).written;
    }
  }

  return { written, staged: staged ? removed.events : [] };
}

const removalsOf = (x: Replaced) => ({ name: x.name, gone: x.was.filter((_, i) => !x.out[i]) });
