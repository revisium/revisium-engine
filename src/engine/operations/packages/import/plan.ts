import type { ApplyResult } from '../../../foundation/types/types.ts';
import type { Pass } from '../../../runtime/jobs/index.ts';
import type { Target } from '../../migrations/index.ts';
import { pieces } from './package.ts';
import type { Args, Manifest, Matched, TableSets, Written } from './types.ts';

export const NONE = { added: 0, adopted: 0, changed: 0, removed: 0 }; // a table's row counts before any

export function reportPlan(matched: Matched[], docs: Record<string, object>, targets: Target[], drop: string[]) {
  return {
    catalog: [
      ...matched.map((x) => catalogEntry(x, docs, targets)),
      ...drop.map((name) => ({ name, change: 'removed', ops: [] })),
    ],
    rows: {} as ApplyResult['rows'],
  };
}

function catalogEntry({ l, to, by }: Matched, docs: Record<string, object>, targets: Target[]) {
  const entry = { name: l.name, change: changeOf(l.name, to !== undefined, docs), by };
  const ops = targets.find((t) => t.name === l.name)?.ops ?? [];
  if (to && to.id !== l.name) {
    return { ...entry, renamedFrom: to.id, ops };
  }

  return { ...entry, ops };
}

function changeOf(name: string, matched: boolean, docs: Record<string, object>) {
  if (!matched) {
    return 'added';
  }

  if (name in docs) {
    return 'changed';
  }

  return 'none';
}

export function passesOf(m: Manifest, a: Args, { loaded, migrated, fresh, written }: TableSets): Pass[] {
  const passes: Pass[] = loaded.flatMap((t) => pieces(m, t.name).map((part) => ({ ...t, step: 'load', part })));
  if (!a.exact) {
    passes.push(...each(loaded, 'reconcile'));
  }

  passes.push(...each(loaded, 'encode'));
  if (!a.exact) {
    passes.push(...each(fresh, 'unstage'));
  }

  passes.push(...each(migrated, 'transform'), ...one('schemas'), ...each(written, 'derive'));
  if (a.mirror) {
    passes.push(...one('remove'));
  }

  passes.push(...one('drain'));
  if (!a.exact) {
    passes.push(...one('unstage'), ...one('report'));
  }

  return passes;
}

const each = (tables: Written, step: string) => tables.map((t) => ({ ...t, step }));

const one = (step: string) => [{ tbl: '', name: '', step }];
