import { createHash } from 'node:crypto';

// Where a method takes its options: `wait` there is not part of a call's identity; effect options are.
const OPTIONS_AT: Record<string, number | ((args: unknown[]) => number)> = {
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

// A request id replays only a call of the same identity: the method and a digest of its arguments.
export function callIdentity(op: string, args: unknown[]): string {
  return (
    op +
    ' ' +
    createHash('md5')
      .update(JSON.stringify(withoutWait(op, args)))
      .digest('hex')
  );
}

function withoutWait(op: string, args: unknown[]): unknown[] {
  if (!(op in OPTIONS_AT)) {
    return args;
  }
  const at = optionsAt(op, args);
  return Object.assign([...args], { [at]: { ...(args[at] as object), wait: undefined } });
}

function optionsAt(op: string, args: unknown[]): number {
  const at = OPTIONS_AT[op];
  return typeof at === 'function' ? at(args) : at;
}
