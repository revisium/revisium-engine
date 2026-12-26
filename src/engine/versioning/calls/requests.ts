// Requests and admission: a call carries a context, and three checks read it. The admission check here (`guard`): every
// method of a handle asks the host's hook, then runs inside the context (store/requests.ts: the context, the request-id
// claim and the Draft version check). Nothing here imports the engine.
import { createHash } from 'node:crypto';
import { EngineError, type Actor, type Call, type Hook } from '../../foundation/types/types.ts';
import { calls, type Running } from './store/requests.ts';

// `wait` is not part of a call's identity (the options argument of the methods that take it); effect options are.
const WAIT: Record<string, number | ((args: unknown[]) => number)> = {
  migrate: 2,
  setSchema: 3,
  setDefinition: (args) => (typeof args[1] === 'string' ? 3 : 2), // (branch, name, document, opts) or (branch, def, opts)
  patchSchema: 3,
  patchDefinition: 3,
  import: 3,
  apply: 3,
  patchMany: 4,
  removeMany: 3,
  upgrade: 1,
  revert: 1,
  squash: 1,
  purgeBranch: 1,
  purgeProject: 1,
};
const optionsAt = (op: string, args: unknown[]) => {
  const at = WAIT[op];
  return typeof at === 'function' ? at(args) : at;
};
const identity = (op: string, args: unknown[]) => {
  const at = optionsAt(op, args);
  const waitless = op in WAIT ? Object.assign([...args], { [at]: { ...(args[at] as object), wait: undefined } }) : args;
  return op + ' ' + createHash('md5').update(JSON.stringify(waitless)).digest('hex');
};

// An actor's id: 1–128 UTF-8 bytes.
const validActor = ({ id }: Actor) => typeof id === 'string' && id !== '' && Buffer.byteLength(id) <= 128;

// The admission check: `raw`'s methods asking `admit` first (refused: `forbidden`, before any statement), each run in its call's context
// (with the engine's recorder); `with` binds another call. Inner calls use `raw`: a call is asked once, by its own name;
// those of a member object by `<member>.<name>` (`audit.log`). A request id on a call that made no deciding write (a
// read) is refused: nothing would be stored to replay.
export function guard<T extends object>(
  raw: T,
  where: { project: number; name: string; rec?: Running['rec'] },
  admit?: Hook,
  call: Call = {},
): T & { with(c: Call): T } {
  const wrap =
    (op: string, fn: (...a: unknown[]) => Promise<unknown>) =>
    async (...args: unknown[]) => {
      if (call.actor && !validActor(call.actor))
        throw new EngineError('invalid_data', `${op}: an actor id is a string of 1–128 UTF-8 bytes`);
      if (admit && !(await admit({ project: where.name, op, args, actor: call.actor })))
        throw new EngineError('forbidden', `${op}: refused by the host`);
      const k: Running = {
        ...call,
        ...where,
        key: call.request ? identity(op, args) : op,
        locked: [],
        started: [],
        op,
        args,
      };
      const out = await calls.run(k, () => fn(...args));
      if (k.request && !k.claimed) throw new EngineError('unsupported', `${op}: a request id needs a call that writes`);
      return out;
    };
  // a member object's methods (the recorder's `audit`) under `<member>.<name>`
  const each = (o: object, prefix = ''): object =>
    Object.fromEntries(
      Object.entries(o).map(([n, f]) => [n, typeof f === 'function' ? wrap(prefix + n, f) : each(f, `${n}.`)]),
    );
  const out = each(raw);
  return Object.assign(out, { with: (c: Call) => guard(raw, where, admit, c) }) as T & { with(c: Call): T };
}
