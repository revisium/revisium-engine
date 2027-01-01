// A handle is built with Object.assign over what `api` and `admin` return. A plugin that implements them with a class
// names the methods a handle takes: they are bound to the instance, and nothing else of it (a field, a helper) reaches
// the handle.
export function methodsOf<T extends object, K extends keyof T>(instance: T, names: readonly K[]): Pick<T, K> {
  const methods: Partial<Pick<T, K>> = {};

  for (const name of names) {
    methods[name] = bound(instance, instance[name]);
  }

  return methods as Pick<T, K>;
}

function bound<T extends object, V>(instance: T, member: V): V {
  if (typeof member === 'function') {
    return member.bind(instance) as V;
  }

  return member;
}
