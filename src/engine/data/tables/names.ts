import { EngineError, type HostOption } from '../../foundation/types/index.ts';

export const DEF = 'project:';
export const BUILTIN = 'builtin:';
export const SET = 'set:';
export const HOST = 'host:';

export const listedByDefault = (name: string, o: HostOption) => o.host === true || !name.startsWith(HOST);

// A built-in keeps its ref as its catalog id, as an upgrade writes it.
export const defId = (name: string) => (name.startsWith(BUILTIN) ? name : DEF + name);

export const kindOf = (id: string) => (id.startsWith(DEF) || id.startsWith(BUILTIN) ? 'def' : 'table');

export const noTable = (name: string) => new EngineError('not_found', `no such table: ${name}`);

export function tableOnly(name: string) {
  if (kindOf(name) !== 'table') {
    throw noTable(name);
  }

  return name;
}

export function requireTables(all: { name: string }[], names?: string[]) {
  for (const name of names ?? []) {
    if (!all.some((t) => t.name === name)) {
      throw noTable(name);
    }
  }
}

export function refuseReservedName(name: string | null) {
  const reserved = name !== null && (kindOf(name) !== 'table' || name.startsWith(SET));
  if (reserved) {
    throw new EngineError('unsupported', `a table name may not start with ${DEF}, ${BUILTIN} or ${SET}`);
  }
}
