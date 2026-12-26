import type { Json, Keys, Scalar } from './types.ts';
import { Use, use } from './use.ts';

const MIN: Json = { string: 'minLength', array: 'minItems' };

const MAX: Json = { string: 'maxLength', array: 'maxItems' };

export class Field<T = unknown, O extends boolean = false, R extends boolean = false> extends Use<T, O, R> {
  default(value: T): this {
    return this.set({ default: value });
  }

  override optional(): Field<T, true, R> {
    return this.copy({ opt: true });
  }

  nullable(): Field<T | null, O, R> {
    return this.set(nullableKeywords(this.node));
  }

  min(bound: number): this {
    return this.set({ [MIN[this.baseType()] ?? 'minimum']: bound });
  }

  max(bound: number): this {
    return this.set({ [MAX[this.baseType()] ?? 'maximum']: bound });
  }

  gt(bound: number): this {
    return this.set({ exclusiveMinimum: bound });
  }

  lt(bound: number): this {
    return this.set({ exclusiveMaximum: bound });
  }

  pattern(re: string | RegExp): this {
    return this.set({ pattern: typeof re === 'string' ? re : re.source });
  }

  formula(this: Field<Scalar | null, O, false>, expression: string): Use<T, O, true> {
    const { title, description, ...result } = this.node;
    const node = { ...use('Formula', { result, expression }).schema, ...notesOf(title, description) };
    return new Use(node, this.opt, this.indexed);
  }

  param(name: string): this {
    return this.set({ 'x-param': name });
  }

  private baseType(): string {
    return [this.node.type].flat()[0];
  }
}

export function field<T, R extends boolean = false>(schema: Json, indexed: Keys[] = []): Field<T, false, R> {
  return new Field<T, false, R>(schema, false, indexed);
}

function nullableKeywords(n: Json): Json {
  if (Array.isArray(n.oneOf)) {
    return { oneOf: [...n.oneOf, { type: 'null' }] };
  }
  if (typeof n.type !== 'string') {
    throw new Error(`nullable: only a node with one type or a union (${JSON.stringify(n)})`);
  }
  if (n.enum) {
    return { type: [n.type, 'null'], enum: [...n.enum, null] };
  }
  return { type: [n.type, 'null'] };
}

function notesOf(title: unknown, description: unknown): Json {
  const notes: Json = {};
  if (title !== undefined) {
    notes.title = title;
  }
  if (description !== undefined) {
    notes.description = description;
  }
  return notes;
}
