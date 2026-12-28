import { EngineError } from '../../../foundation/types/index.ts';
import type { Node } from '../../../foundation/schema-model/index.ts';
import type { Plugin } from '../../../runtime/plugin-host/index.ts';

const UNHANDLED_VIAS = ['oneOf', 'additionalProperties'];

export function refuseUnhandledPlaces(plugins: Plugin[], ns: Node[]) {
  const loops = ns.filter((l) => l.loop !== undefined);
  // A shared definition used inside the recursive part is reached through its entry.
  const repeats = (a: Node) => loops.some((l) => l.owner === a.owner && `${a.ptr}/`.startsWith(`${l.loop}/`));
  const unhandled = (n: Node) => lineage(n).some((a) => UNHANDLED_VIAS.includes(a.via) || repeats(a));
  const found = ns.flatMap((n) =>
    plugins.filter((p) => p.keyword in n.schema && unhandled(n)).map((p) => [n.use?.$ref ?? p.keyword, placeOf(n)]),
  );
  if (found.length) {
    const [kind, place] = found[0];
    throw new EngineError(
      'unsupported',
      `${kind} inside a union arm, a dictionary value or a recursive tree: ${place}`,
    );
  }
}

const lineage = (n?: Node): Node[] => (n ? [n, ...lineage(n.parent)] : []);

const placeOf = (n: Node) => `${n.owner ?? ''}${n.ptr}`;
