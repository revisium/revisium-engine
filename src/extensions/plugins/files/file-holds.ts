import { EngineError } from '../../../engine/foundation/types/index.ts';
import type { Point, Q } from '../../contract.ts';
import { forgetFreedKeys, freedAmong, freedKeys } from './store/freed.ts';
import { heldKeys, insertHolds, usageOf, type Hold, type NewHold, type Usage } from './store/holds.ts';

export class FileHolds {
  constructor(
    private readonly q: Q,
    private readonly point?: Point,
  ) {}

  held(keys: string[], job?: string): Promise<Hold[]> {
    return heldKeys(this.q, this.point, keys, job);
  }

  async hold(holds: NewHold[], job?: string): Promise<void> {
    await this.refuseFreedKeys(holds.map((hold) => hold.key));
    await insertHolds(this.q, this.point, holds, job);
  }

  freed(): Promise<string[]> {
    return freedKeys(this.q);
  }

  forget(keys: string[]): Promise<void> {
    return forgetFreedKeys(this.q, keys);
  }

  usage(projects?: string[]): Promise<Usage[]> {
    return usageOf(this.q, projects);
  }

  private async refuseFreedKeys(keys: string[]): Promise<void> {
    const freed = await freedAmong(this.q, keys);

    if (freed.length) {
      throw new EngineError('exists', `files being deleted by the host: ${freed.join(', ')}`);
    }
  }
}
