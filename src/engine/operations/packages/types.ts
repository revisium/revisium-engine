import type { Scope } from '../../foundation/db/index.ts';

// The project a handle's package operations act in, with the parts they use; `project`, its name, is an export's source.
export type Handle<E> = { engine: E; s: Scope };
export type Named<E> = Handle<E> & { project: string };
