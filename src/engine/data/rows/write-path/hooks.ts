import type { Ctx, Event, Plugin } from '../../../runtime/plugin-host/index.ts';

export async function prepare<E extends Event>(plugins: Plugin[], ctx: Ctx, e: E): Promise<E> {
  for (const p of plugins) {
    await p.prepare?.(ctx, e);
  }

  return e;
}

// Plugins `before` (locks), then the write of one event.
export async function persist<T>(plugins: Plugin[], ctx: Ctx, e: Event, save: () => Promise<T>): Promise<T> {
  for (const p of plugins) {
    await p.before?.(ctx, e);
  }

  return save();
}

// Plugins `after` of each event, in order: on the fresh state, they verify (throw = roll back) or follow up.
export async function verify(plugins: Plugin[], ctx: Ctx, events: Event[]) {
  for (const e of events) {
    for (const p of plugins) {
      await p.after?.(ctx, e);
    }
  }
}

export async function around<T>(plugins: Plugin[], ctx: Ctx, e: Event, save: () => Promise<T>): Promise<T> {
  const out = await persist(plugins, ctx, e, save);
  await verify(plugins, ctx, [e]);

  return out;
}
