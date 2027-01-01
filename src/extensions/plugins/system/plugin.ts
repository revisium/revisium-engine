import { SYS, type Plugin } from '../../contract.ts';
import { BUILTINS } from './builtins.ts';
import { systemFieldsOf } from './fields.ts';
import { showSystemFields, stripSystemFields } from './rows.ts';
import { refuseUnsupportedSchema } from './schema-checks.ts';

export const system: Plugin = {
  keyword: SYS,
  builtins: BUILTINS,

  async prepare(_, e) {
    if (e.kind !== 'rows') {
      return;
    }
    const sys = systemFieldsOf(e.nodes);
    if (sys.length) {
      e.rows = e.rows.map((r) => ({ ...r, data: stripSystemFields(r.data, sys) }));
    }
  },

  async after(_, e) {
    if (e.kind === 'schema') {
      refuseUnsupportedSchema(e.nodes, e.was);
    }
  },

  project(nodes, rows) {
    const sys = systemFieldsOf(nodes);
    if (!sys.length) {
      return rows;
    }
    return rows.map((r) => showSystemFields(r, sys));
  },
};
