import type {
  At,
  Built,
  DefinitionArgs,
  Expect,
  HostOption,
  Op,
  SaveOptions,
  SchemaPatch,
  Wait,
} from '../../../foundation/types/index.ts';
import {
  createDefinition,
  createTable,
  defId,
  definitionAt,
  definitionsAt,
  deleteDefinition,
  moveTable,
  schemaAt,
  tableOnly,
  tablesAt,
} from '../../../data/tables/index.ts';
import { migrating, upgrade } from '../../../operations/migrations/index.ts';
import type { Scoped } from '../types.ts';
import { documentOf, documentSave, named, saveOptions } from './documents.ts';

export function tableMethods(own: Scoped) {
  const { engine: core, s } = own;
  return {
    createTable: (branch: string, name: string, schema: object | Built) =>
      createTable(core, s, { branch, name, schema: documentOf(schema) }),
    renameTable: (branch: string, name: string, to: string, o?: Expect) => moveTable(core, s, { branch, name, to }, o),
    deleteTable: (branch: string, name: string, o?: Expect) => moveTable(core, s, { branch, name, to: null }, o),
    tables: (at: At, o?: HostOption) => tablesAt(core.db, s, at, o),
    schema: (at: At, name: string, o: { bundle?: boolean } = {}) => schemaAt(own, at, name, Boolean(o.bundle)),
    migrate: (branch: string, ops: Op[], o?: SaveOptions) =>
      migrating(core, s, { branch, op: 'migrate', args: { ops } }, o),
    setSchema: (branch: string, name: string, document: object | Built, o?: SaveOptions) =>
      migrating(core, s, documentSave(branch, tableOnly(name), document), saveOptions(document, o)),
    patchSchema: (branch: string, name: string, patch: SchemaPatch[], o?: SaveOptions) =>
      migrating(core, s, { branch, op: 'patchSchema', args: { name: tableOnly(name), patch } }, o),
    setDefinition: (branch: string, ...a: DefinitionArgs<SaveOptions>) => {
      const [name, document, o] = named(a);
      return migrating(core, s, documentSave(branch, defId(name), document), saveOptions(document, o));
    },
    patchDefinition: (branch: string, name: string, patch: SchemaPatch[], o?: SaveOptions) =>
      migrating(core, s, { branch, op: 'patchSchema', args: { name: defId(name), patch } }, o),
  };
}

export function definitionMethods({ engine: core, s }: Scoped) {
  return {
    createDefinition: (branch: string, ...a: DefinitionArgs<never>) => {
      const [name, schema] = named(a);
      return createDefinition(core, s, { branch, name, schema: documentOf(schema) });
    },
    deleteDefinition: (branch: string, name: string, o?: Expect) => deleteDefinition(core, s, { branch, name }, o),
    upgrade: (branch: string, o?: Wait) => upgrade(core, s, branch, o),
    definition: (at: At, name: string) => definitionAt(core, s, at, name),
    definitions: (at: At) => definitionsAt(core, s, at),
  };
}
