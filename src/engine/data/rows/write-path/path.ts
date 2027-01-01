import type { Ctx, Event, Plugin } from '../../../runtime/plugin-host/index.ts';
import { around, persist, prepare, verify } from './hooks.ts';
import { lock } from './lock.ts';
import { prepareRows } from './prepared.ts';
import { replace } from './replace.ts';
import { stage, write } from './stage.ts';
import type { Part, ReplaceOpts, Replaced, TableOf, TableRows, WriteOpts } from './types.ts';

// The one write path of a Draft's changes, over the hooks in their order (`plugins`, filled by the composer).
export function writePath(plugins: Plugin[], tableOf: TableOf) {
  const writer = { plugins, tableOf };

  return {
    prepare: <E extends Event>(ctx: Ctx, e: E) => prepare(plugins, ctx, e),
    prepareRows: (ctx: Ctx, part: TableRows, o?: WriteOpts) => prepareRows(plugins, ctx, part, o),
    persist: <T>(ctx: Ctx, e: Event, save: () => Promise<T>) => persist(plugins, ctx, e, save),
    verify: (ctx: Ctx, events: Event[]) => verify(plugins, ctx, events),
    around: <T>(ctx: Ctx, e: Event, save: () => Promise<T>) => around(plugins, ctx, e, save),
    stage: (ctx: Ctx, parts: Part[], o?: WriteOpts) => stage(writer, ctx, parts, o),
    write: (ctx: Ctx, parts: Part[], o?: WriteOpts) => write(writer, ctx, parts, o),
    replace: (ctx: Ctx, parts: Replaced[], o?: ReplaceOpts) => replace(writer, ctx, parts, o),
    lock,
  };
}

export type WritePath = ReturnType<typeof writePath>;
