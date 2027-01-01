import assert from 'node:assert/strict';
import { test } from 'vitest';
import { methodsOf } from '../methods.ts';

class Greeter {
  readonly wave = (): string => `*waves at ${this.name}*`;

  constructor(private readonly name: string) {}

  greet(): string {
    return this.helloTo(this.name);
  }

  private helloTo(name: string): string {
    return `hello, ${name}`;
  }
}

class LoudGreeter extends Greeter {
  shout(): string {
    return this.greet().toUpperCase();
  }
}

test('a handle built with Object.assign takes the named methods, bound: inherited ones and own function fields', () => {
  const handle = Object.assign({}, methodsOf(new LoudGreeter('shop'), ['greet', 'shout', 'wave']));

  assert.deepEqual(Object.keys(handle).sort(), ['greet', 'shout', 'wave']);
  assert.equal(handle.shout(), 'HELLO, SHOP');
  assert.equal(handle.wave(), '*waves at shop*');
});

test('a helper or a field it does not name does not reach the handle', () => {
  const handle: object = methodsOf(new Greeter('shop'), ['greet']);

  assert.equal('helloTo' in handle, false);
  assert.equal('name' in handle, false);
});
