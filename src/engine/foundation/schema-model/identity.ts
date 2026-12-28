import { randomUUID } from 'node:crypto';
import { ID, ORDER, listedOrder } from './keywords.ts';
import { invalid } from './refusals.ts';
import type { Node, Refs } from './types.ts';
import { effective, nodes } from './walk.ts';
import { typesOf } from './fields.ts';
import { checkWritten, refuseReservedNames } from './written.ts';

// A cast converts between these, so identity by place takes them as one kind of value.
const CASTABLE = ['string', 'number', 'integer'];

export function identify(doc: object, head?: object, name?: string, refs?: Refs): any {
  const s = JSON.parse(JSON.stringify(doc));
  const all = nodes(s);
  const given = givenIds(all);
  refuseReservedNames(all);
  if (name !== undefined) {
    checkWritten(all, name, refs);
  }
  const stored = new Map(head ? nodes(head).map((n) => [place(n), n.schema]) : []);
  adoptIds(all, stored, given, refs);
  const byId = new Map([...stored.values()].map((n) => [n[ID], n]));
  for (const { schema: node } of all) {
    if (node.properties && typeof node.properties === 'object') {
      followRenames(node, byId.get(node[ID]));
    }
  }
  return s;
}

export function issuedIds(doc: object, head?: object): void {
  const known = new Set(head ? nodes(head).map((n) => n.schema[ID]) : []);
  const foreign = nodes(doc).flatMap((n) =>
    n.schema[ID] === undefined || known.has(n.schema[ID]) ? [] : n.schema[ID],
  );
  if (foreign.length) {
    invalid(`x-id not in the Draft schema (ids are issued by the engine): ${foreign.join(', ')}`);
  }
}

export const compatible = (now: object, was: object) => valueKind(now) === valueKind(was);

const valueKind = (s: any) =>
  s.$ref ?? [...new Set(typesOf(s).map((t) => (CASTABLE.includes(t) ? 'scalar' : t)))].sort().join();

const place = (n: Node) => `${n.parent?.schema[ID] ?? ''}${n.ptr.slice(n.parent?.ptr.length ?? 0)}`;

function givenIds(all: Node[]): unknown[] {
  const given = all.map((n) => n.schema[ID]).filter((id) => id !== undefined);
  if (new Set(given).size < given.length) {
    invalid('an x-id is given to two nodes');
  }
  return given;
}

// A parent is identified before its members: a member's place is read from its parent's id.
function adoptIds(all: Node[], stored: Map<string, any>, given: unknown[], refs?: Refs): void {
  for (const n of all) {
    const was = stored.get(place(n));
    const adopts = was && !given.includes(was[ID]) && compatible(effective(n.schema, refs), effective(was, refs));
    n.schema[ID] ??= adopts ? was[ID] : randomUUID().slice(0, 8);
  }
}

function followRenames(node: any, was: any): void {
  const props = Object.keys(node.properties);
  const old = was?.properties ?? {};
  const now = (k: string): string => {
    if (props.includes(k)) {
      return k;
    }
    return props.find((p) => old[k] && node.properties[p][ID] === old[k][ID]) ?? k;
  };
  node[ORDER] = [
    ...new Set([
      ...listedOrder(node)
        .map(now)
        .filter((k) => props.includes(k)),
      ...props,
    ]),
  ];
  if (Array.isArray(node.required)) {
    node.required = node.required.map(now);
  }
}
