import { nodesOf } from './shape.ts';
import type { Json, Keys } from './types.ts';
import { Use, type Any } from './use.ts';

export class Def<T> extends Use<T> {
  constructor(
    readonly name: string,
    schema: Json,
  ) {
    super(schema, false);
  }

  override get node(): Json {
    return { $ref: `project:${this.name}` };
  }

  with(args?: Record<string, Any>): Use<T> {
    return new Use<T>({ ...this.node, ...withArgs(args) }, false);
  }

  protected override copy(change: { schema?: Json; opt?: boolean; indexed?: Keys[] }): any {
    return Object.assign(this.with(), change);
  }
}

export function withArgs(args?: Record<string, Any>): Json {
  if (!args) {
    return {};
  }
  return { 'x-with': nodesOf(args) };
}

export function declaringSlots(body: Json): Json {
  const slots = slotsOf(body).map((k) => [k, { 'x-slot': true }]);
  if (!slots.length) {
    return body;
  }
  return { ...body, 'x-params': { properties: Object.fromEntries(slots) } };
}

function slotsOf(n: unknown): string[] {
  const entries = Object.entries(n && typeof n === 'object' ? n : {});
  return entries.flatMap(([k, v]) => (k === 'x-param' ? [v] : slotsOf(v)));
}
