import { EngineError } from '../../../foundation/types/index.ts';
import type { Ctx, Enqueue } from '../../../runtime/plugin-host/index.ts';
import { draftEdited } from '../../../versioning/branches/index.ts';
import { BUILTIN, catalog } from '../../../data/tables/index.ts';
import { manifest } from './read-package.ts';
import type { Args } from './types.ts';

// In the enqueue transaction (the branch locked exclusively): the manifest, the target's state, the options.
export async function admitImport(ctx: Ctx, args: Args): Promise<Enqueue> {
  const m = manifest(args.dir, args.digest);
  const tables = new Set(m.parts.map((p) => p.table));
  await refuseTarget(ctx, args);
  refuseOptions(args, tables);
  return { kind: args.exact ? 'import' : 'apply', args };
}

async function refuseTarget(ctx: Ctx, args: Args) {
  const edited = await draftEdited(ctx.q, ctx.p);
  const empty = !edited && (await catalog(ctx.q, ctx.p)).content.every((r) => r.id.startsWith(BUILTIN));
  if (args.exact && !empty) {
    throw new EngineError('invalid_state', 'import takes an empty project; apply takes one with content');
  }

  if (edited) {
    throw new EngineError(
      'invalid_state',
      'the Draft has changes (an edit and its undo count too): commit or revert them first',
    );
  }
}

function refuseOptions(args: Args, tables: Set<string | undefined>) {
  if (args.mirror && args.rowsOf !== undefined) {
    throw new EngineError('unsupported', 'mirror takes a whole package: not with rowsOf');
  }

  for (const t of args.rowsOf ?? []) {
    if (!tables.has(t)) {
      throw new EngineError('not_found', `no table ${t} in the package`);
    }
  }
}
