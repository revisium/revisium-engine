import { type Q, ENGINE, ownedStep, stamp } from '../../../foundation/db/index.ts';
import type { Storage } from '../storage.ts';
import { refused } from './refused.ts';

export function refuseSharedNames(storages: Storage[]) {
  const names = [ENGINE, ...storages.map((s) => s.name)];
  if (new Set(names).size < names.length) {
    throw refused(`owners of tables share a name: ${names.join(', ')}`);
  }
}

export async function upgradeOwners(q: Q, storages: Storage[], found: Map<string, number>) {
  refuseStrangers(storages, found);
  // Every owner is checked before any step runs: a refusal leaves the database as it was.
  const runs = storages.map((s) => ({ s, steps: stepsOf(s, found.get(s.name)) }));
  for (const { s, steps } of runs.filter((r) => r.steps.length)) {
    for (const step of steps) {
      await ownedStep(q, step);
    }
    await stamp(q, s.name, s.format);
  }
}

function refuseStrangers(storages: Storage[], found: Map<string, number>) {
  const stranger = [...found.keys()].find((o) => o !== ENGINE && !storages.some((s) => s.name === o));
  if (stranger) {
    throw refused(`the database has tables of owner ${stranger}, which this engine was created without`);
  }
}

function stepsOf(s: Storage, stamped: number | undefined): string[] {
  if (stamped === undefined) {
    return [s.ddl];
  }
  if (stamped > s.format) {
    throw refused(`owner ${s.name} is in format ${stamped}; this engine reads format ${s.format}`);
  }
  const from = Array.from({ length: s.format - stamped }, (_, i) => stamped + i);
  const missing = from.find((n) => s.upgrades?.[n] === undefined);
  if (missing !== undefined) {
    throw refused(`owner ${s.name} has no upgrade step from format ${missing}`);
  }
  return from.map((n) => s.upgrades![n]);
}
