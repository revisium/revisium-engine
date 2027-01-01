import assert from 'node:assert/strict';
import { test } from 'vitest';
import { methodsOf } from '../methods.ts';

class Greeter {
  constructor(private readonly name: string) {}

  greet(): string {
    return `hello, ${this.name}`;
  }
}

class LoudGreeter extends Greeter {
  shout(): string {
    return this.greet().toUpperCase();
  }
}

test("a class instance's methods reach a handle built with Object.assign, bound to it, and its fields do not", () => {
  const handle = Object.assign({}, methodsOf(new LoudGreeter('shop')));

  assert.deepEqual(Object.keys(handle).sort(), ['greet', 'shout']);
  assert.equal(handle.greet(), 'hello, shop');
  assert.equal(handle.shout(), 'HELLO, SHOP');
});

test('a plain object passes through unchanged', () => {
  const plain = { greet: () => 'hello' };

  assert.equal(methodsOf(plain), plain);
});
