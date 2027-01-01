import { EngineError } from '../../../engine/foundation/types/index.ts';
import { fields, type Ctx, type Node, type Table } from '../../contract.ts';
import { KEYWORD } from './file-documents.ts';

type Subject = { table: string; id: string };

export async function refusePendingUploads(ctx: Ctx): Promise<void> {
  const pending = await rowsWithPendingUploads(ctx);

  if (pending.length) {
    const named = pending.map((row) => `${row.table}/${row.id}`).join(', ');

    throw new EngineError('upload_pending', `files not uploaded in: ${named}`, pending);
  }
}

export function pendingUploadPaths(nodes: Node[]): string[] {
  return fields(nodes, KEYWORD).map((field) => `$.${field.path.replaceAll('[]', '[*]')}.status ? (@ == "pending")`);
}

async function rowsWithPendingUploads(ctx: Ctx): Promise<Subject[]> {
  const pending: Subject[] = [];

  for (const table of await ctx.tables()) {
    pending.push(...(await rowsOfTableWithPendingUploads(ctx, table)));
  }

  return pending;
}

async function rowsOfTableWithPendingUploads(ctx: Ctx, table: Table): Promise<Subject[]> {
  const paths = pendingUploadPaths(table.nodes);

  if (!paths.length) {
    return [];
  }

  const ids = await ctx.store.writtenMatching(table.uid, paths);

  return ids.map((id) => ({ table: table.name, id }));
}
