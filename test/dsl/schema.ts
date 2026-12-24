// The DSL's own schema helpers: chains write documents with these, never with the engine's builder.
export const str = { type: 'string' };
export const num = { type: 'number' };
export const int = { type: 'integer' };
export const bool = { type: 'boolean' };
export const obj = (properties: Record<string, object>) => ({
  type: 'object',
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
});
export const arr = (items: object) => ({ type: 'array', items });
// Kinds: the written use; `o`: nullable, onRemove, default.
const kind = (name: string, args: object) => ({ $ref: `builtin:${name}`, 'x-with': args });
export const link = (to: string, o: object = {}) => kind('Link', { to, ...o });
export const use = (definition: string, args?: object) => ({
  $ref: `project:${definition}`,
  ...(args && { 'x-with': args }),
});
export const local = (entry: string) => ({ $ref: `#/$defs/${entry}` });

// Regression and feature tests (counted apart): document saves, to the end of the file.
// A read-back document (dsl/adapter.ts `readBack`): the Draft's document, ids kept, root members renamed and added.
export const readBack = (renames: Record<string, string>, added: Record<string, object> = {}) => ({ renames, added });

// The Draft's read of the document (`schema()`, `definition()`), fed back to its save as it is.
export const asRead = () => ({ asRead: true });

// A definition document declaring schema slots in `x-params` (by default, those it marks).
const marked = (n: unknown): string[] =>
  Object.entries(n && typeof n === 'object' ? n : {}).flatMap(([k, v]) => (k === 'x-param' ? [v] : marked(v)));
export const withSlots = (doc: object, ...slots: string[]) => ({
  ...doc,
  'x-params': {
    properties: Object.fromEntries((slots.length ? slots : marked(doc)).map((k) => [k, { 'x-slot': true }])),
  },
});

// The other kinds, written as uses (a formula's result: a scalar type, nullable or not, a default).
export const linkPair = (to: string[], o: object = {}) => kind('LinkPair', { to, ...o });
export const tableRef = (o: object = {}) => ({
  $ref: 'builtin:TableRef',
  ...(Object.keys(o).length && { 'x-with': o }),
});
export const fieldRef = (of: string, o: object = {}) => kind('FieldRef', { of, ...o });
export const formula = (expression: string, result: object = { type: 'number' }) =>
  kind('Formula', { result, expression });
