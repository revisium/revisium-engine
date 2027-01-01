import { SYS, type Node } from '../../contract.ts';
import { systemFieldsOf, unsupported } from './fields.ts';

export function refuseUnsupportedSchema(nodes: Node[], was: Node[] = []): void {
  systemFieldsOf(nodes);
  refuseTurnedField(nodes, was);
}

function refuseTurnedField(nodes: Node[], was: Node[]): void {
  const before = systemByIdentity(was);
  const turned = [...systemByIdentity(nodes)].find(([id, sys]) => before.has(id) && before.get(id) !== sys);
  if (turned) {
    const [id, sys] = turned;
    throw unsupported(`${id}: a field turns ${sys ? 'into' : 'from'} a system field; remove it and add the other`);
  }
}

function systemByIdentity(nodes: Node[]): Map<unknown, boolean> {
  return new Map(nodes.filter((n) => n.path).map((n) => [identityOf(n), SYS in n.schema]));
}

// A system field's own x-id is its built-in's, the same at every use: its use site tells two of them apart.
function identityOf(n: Node): unknown {
  return SYS in n.schema ? n.site?.at(-2) : n.schema['x-id'];
}
