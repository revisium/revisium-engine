import { EngineError } from '../../../engine/foundation/types/index.ts';
import { fields, type Ctx, type Node } from '../../contract.ts';
import { KEYWORD } from './file-versions.ts';

type Subject = { table: string; id: string };

export async function refusePendingUploads(ctx: Ctx): Promise<void> {
  const pending: Subject[] = [];
  for (const t of await ctx.tables()) {
    const paths = pendingPaths(t.nodes);
    if (paths.length) {
      const ids = await ctx.store.writtenMatching(t.uid, paths);
      pending.push(...ids.map((id) => ({ table: t.name, id })));
    }
  }
  if (pending.length) {
    const named = pending.map((p) => `${p.table}/${p.id}`).join(', ');
    throw new EngineError('upload_pending', `files not uploaded in: ${named}`, pending);
  }
}

function pendingPaths(nodes: Node[]): string[] {
  return fields(nodes, KEYWORD).map((f) => `$.${f.path.replaceAll('[]', '[*]')}.status ? (@ == "pending")`);
}
