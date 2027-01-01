import { EngineError } from '../types/index.ts';

type DatabaseError = { code?: string; table?: string; message: string };

// A unique violation on a project or branch is a name taken; on any other table, two writers of one new key at once,
// which a re-read and a retry resolve.
export function refusal(e: DatabaseError): EngineError | undefined {
  if (e.code === '23505') {
    return new EngineError(nameTaken(e) ? 'exists' : 'conflict', e.message);
  }
  if (e.code === '23514' && e.table === 'rev') {
    return new EngineError('invalid_data', 'a commit message is at most 2,048 bytes');
  }
  return undefined;
}

function nameTaken(e: DatabaseError): boolean {
  return e.table === 'project' || e.table === 'branch';
}
