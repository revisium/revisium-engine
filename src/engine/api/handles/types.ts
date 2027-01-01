import type { Scope } from '../../foundation/db/index.ts';
import type { Core } from '../compose/compose.ts';

// The project a handle acts in: the Draft and package operations take it as it is.
export type Scoped = { engine: Core; s: Scope; project: string };
