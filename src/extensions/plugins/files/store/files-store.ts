import type { Point, Q } from '../../../contract.ts';
import { FreedKeys } from './freed-keys.ts';
import { HeldKeys } from './held-keys.ts';

export class FilesStore {
  readonly held: HeldKeys;

  readonly freed: FreedKeys;

  constructor(q: Q, point?: Point) {
    this.held = new HeldKeys(q, point);
    this.freed = new FreedKeys(q);
  }
}
