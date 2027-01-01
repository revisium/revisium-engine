import type { ApplyResult } from '../../../foundation/types/index.ts';
import type { Pass } from '../../../runtime/jobs/index.ts';
import type { Target } from '../../migrations/index.ts';
import { pieces } from './read-package.ts';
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

// Every pass of an import, in order; joined by concat, as a table list may be too long to spread into a call.
export function passesOf(m: Manifest, a: Args, { loaded, migrated, fresh, written }: TableSets): Pass[] {
  const loads: Pass[] = loaded.flatMap((t) => pieces(m, t.name).map((part) => ({ ...t, step: 'load', part })));
  const reconciles = a.exact ? [] : each(loaded, 'reconcile');
  const unstages = a.exact ? [] : each(fresh, 'unstage');
  const removal = a.mirror ? one('remove') : [];
  const closing = a.exact ? [] : one('unstage').concat(one('report'));
  return loads.concat(
    reconciles,
    each(loaded, 'encode'),
    unstages,
    each(migrated, 'transform'),
    one('schemas'),
    each(written, 'derive'),
    removal,
    one('drain'),
    closing,
  );
}

const each = (tables: Written, step: string) => tables.map((t) => ({ ...t, step }));

const one = (step: string) => [{ tbl: '', name: '', step }];
