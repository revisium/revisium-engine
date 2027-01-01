// A handle is built with Object.assign, which copies own properties only: a class instance's methods sit on its
// prototype, and its fields are not the handle's.
export function methodsOf<T extends object>(instance: T): T {
  if (isPlain(instance)) {
    return instance;
  }

  const methods: Record<string, unknown> = {};

  for (let proto = Object.getPrototypeOf(instance); proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
    for (const name of Object.getOwnPropertyNames(proto)) {
      const { value } = Object.getOwnPropertyDescriptor(proto, name)!;

      if (name !== 'constructor' && !(name in methods) && typeof value === 'function') {
        methods[name] = value.bind(instance);
      }
    }
  }

  return methods as T;
}

function isPlain(value: object): boolean {
  const proto = Object.getPrototypeOf(value);

  return proto === null || proto === Object.prototype;
}
