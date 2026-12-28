import type { Row, RowTimes } from '../../foundation/types/index.ts';
import type { Node } from '../../foundation/schema-model/index.ts';
import type { Ctx, Shown } from '../../runtime/plugin-host/index.ts';
import { versionedRows } from '../../versioning/versions/index.ts';
import { readable } from '../refs/index.ts';
import type { Uses } from './types.ts';

type Showing = Pick<Uses, 'plugins' | 'edges' | 'ctxOf'>;

type ReadAt = Pick<Ctx, 'q' | 'p'>;

export const times = ({ created, updated }: Partial<Shown>): RowTimes => ({ createdAt: created!, updatedAt: updated! });

export function asRead({ id, data, version, note, ...r }: Row & Shown) {
  const row = { id, data, version, ...times(r) };
  if (!note) {
    return row;
  }

  return { ...row, note };
}

// References by the id their row has at the point first, then each plugin's projection.
export const shown = async <R extends Shown>(
  { plugins, edges, ctxOf }: Showing,
  at: ReadAt,
  nodes: Node[],
  rows: R[],
) => plugins.reduce((rs, pl) => pl.project?.(nodes, rs) ?? rs, await readable(edges, ctxOf(at.q, at.p), nodes, rows));

export async function versionsOf(engine: Showing, { q, p }: ReadAt, nodes: Node[], uids: string[]) {
  const rows = await versionedRows(q, p, uids);

  return (await shown(engine, { q, p }, nodes, rows)).map((r) => r.version!);
}
