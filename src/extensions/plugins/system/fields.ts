import { EngineError } from '../../../engine/foundation/types/index.ts';
import { SYS, fields, projected, type Node } from '../../contract.ts';

export type Kind = 'createdAt' | 'updatedAt' | 'id' | 'version';

export const KINDS: Kind[] = ['createdAt', 'updatedAt', 'id', 'version'];

export type SystemField = { kind: Kind; keys: string[]; projectedDepth: number };

export function unsupported(why: string): EngineError {
  return new EngineError('unsupported', `system field ${why}`);
}

export function systemFieldsOf(nodes: Node[]): SystemField[] {
  return fields(nodes, SYS).map((f) => {
    if (f.keys.includes('*')) {
      throw unsupported(`inside an array item: ${f.path}`);
    }
    return { kind: f.value as Kind, keys: f.keys, projectedDepth: projectedDepthOf(nodes, f.keys) };
  });
}

function projectedDepthOf(nodes: Node[], keys: string[]): number {
  const nodeAt = (depth: number) => nodes.find((n) => n.path?.join() === keys.slice(0, depth).join());
  return keys.findIndex((_, i) => projected(nodes, nodeAt(i + 1))) + 1;
}
