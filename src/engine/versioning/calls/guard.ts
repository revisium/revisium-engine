import { EngineError, type Actor, type Call, type Hook } from '../../foundation/types/index.ts';
import { calls, type Running, type Upkeep } from './context.ts';
import type { CallRecorder } from './facts.ts';
import { callIdentity } from './identity.ts';

type Where = { project: number; name: string; upkeep: Upkeep; rec?: CallRecorder };

type Guarded<T> = T & { with(c: Call): T };

type Method = (...args: unknown[]) => Promise<unknown>;

type Admission = { where: Where; admit?: Hook; call: Call };

// Each method of `raw` asks `admit` first, then runs in its call's context; `with` binds another call. A method of a
// member object is asked as `<member>.<name>` (`audit.log`). Inner calls use `raw`, so a call is asked once.
export function guard<T extends object>(raw: T, where: Where, admit?: Hook, call: Call = {}): Guarded<T> {
  const methods = guardedMethods(raw, '', { where, admit, call });
  return Object.assign(methods, { with: (c: Call) => guard(raw, where, admit, c) }) as Guarded<T>;
}

function guardedMethods(o: object, prefix: string, at: Admission): object {
  return Object.fromEntries(
    Object.entries(o).map(([n, f]) => [
      n,
      typeof f === 'function' ? guardedMethod(prefix + n, f, at) : guardedMethods(f, `${n}.`, at),
    ]),
  );
}

function guardedMethod(op: string, fn: Method, at: Admission): Method {
  return async (...given: unknown[]) => {
    const args = given.map(takenAtCall);
    await admitCall(op, args, at);
    const k = runningCall(op, args, at);
    const out = await calls.run(k, () => fn(...args));
    // A read stores nothing a retry could replay.
    if (k.request && !k.claimed) {
      throw new EngineError('unsupported', `${op}: a request id needs a call that writes`);
    }
    return out;
  };
}

// Admission awaits: a caller may change its objects before the method runs, so each is taken one level deep now.
function takenAtCall(arg: unknown): unknown {
  if (isPlainObject(arg)) {
    return { ...arg };
  }
  return arg;
}

function isPlainObject(arg: unknown): arg is object {
  if (typeof arg !== 'object' || arg === null) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(arg);
  return proto === Object.prototype || proto === null;
}

async function admitCall(op: string, args: unknown[], { where, admit, call }: Admission): Promise<void> {
  if (call.actor && !validActor(call.actor)) {
    throw new EngineError('invalid_data', `${op}: an actor id is a string of 1–128 UTF-8 bytes`);
  }
  if (admit && !(await admit({ project: where.name, op, args, actor: call.actor }))) {
    throw new EngineError('forbidden', `${op}: refused by the host`);
  }
}

function validActor({ id }: Actor): boolean {
  return typeof id === 'string' && id !== '' && Buffer.byteLength(id) <= 128;
}

function runningCall(op: string, args: unknown[], { where, call }: Admission): Running {
  return {
    ...call,
    ...where,
    key: call.request ? callIdentity(op, args) : op,
    locked: [],
    started: [],
    op,
    args,
  };
}
