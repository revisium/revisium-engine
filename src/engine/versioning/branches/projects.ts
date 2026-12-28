import { EngineError } from '../../foundation/types/index.ts';
import type { Q } from '../../foundation/db/index.ts';
import { projectIsLive } from './store/projects.ts';

// Refused when the project is deleted or gone: not_found.
export async function alive(q: Q, project: number): Promise<void> {
  if (!(await projectIsLive(q, project))) {
    throw new EngineError('not_found', 'no such project');
  }
}
