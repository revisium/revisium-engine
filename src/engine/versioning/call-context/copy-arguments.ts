// A plain object, of any realm (`node:vm` too), is copied one level deep with every own property as it is: one not
// enumerable stays, an accessor stays an accessor (read when the method reads it), and the prototype is the original's.
// Any other value, a class instance or an object of another prototype, is passed as it is.
export function takenAtCall<T>(arg: T): T {
  if (!isPlainObject(arg)) {
    return arg;
  }
  return Object.create(Object.getPrototypeOf(arg), Object.getOwnPropertyDescriptors(arg));
}

// Plain: no prototype, or a prototype that has none (the `Object.prototype` of some realm).
function isPlainObject(arg: unknown): arg is object {
  if (typeof arg !== 'object' || arg === null) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(arg);
  return proto === null || Object.getPrototypeOf(proto) === null;
}
