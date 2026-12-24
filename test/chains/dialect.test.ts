// The dialect beyond the model's subset: nullable, unions (by kind and by tag), dictionaries, constraints, enum; a
// tightening save is refused naming the rows it would break; one `$id` in two tables.
import { chain } from '../dsl/run.ts';
import { commit, draft, migrate, patchSchema, putMany, put, refused, rows, see, table } from '../dsl/actions.ts';
import { num, obj, str } from '../dsl/schema.ts';

const EMAIL = obj({ kind: { const: 'email' }, address: str });
const SMS = obj({ kind: { const: 'sms' }, number: str });
const people = obj({
  name: { type: 'string', minLength: 1, maxLength: 10, pattern: '^[A-Z]' },
  age: { type: ['integer', 'null'], minimum: 0, maximum: 150 },
  status: { type: 'string', enum: ['draft', 'done', 'old'] },
  score: { oneOf: [num, str] },
  contact: { oneOf: [EMAIL, SMS] },
  rates: { type: 'object', additionalProperties: num },
});
const validAnn = {
  name: 'Ann',
  age: 30,
  status: 'done',
  score: 5,
  contact: { kind: 'email', address: 'ann@example.org' },
  rates: { usd: 2 },
};
const validBob = {
  name: 'Bob',
  age: null,
  status: 'old',
  score: 'high',
  contact: { kind: 'sms', number: '1' },
  rates: {},
};
const invalidFields = [
  { name: '' },
  { name: 'ann' },
  { age: 1.5 },
  { status: 'gone' },
  { score: true },
  { contact: { kind: 'fax' } },
];
chain('dialect: writes check every keyword; a tightening save names the rows it breaks; a dictionary value cast', [
  table('people', people),
  putMany('people', [
    { id: 'ann', data: validAnn },
    { id: 'bob', data: validBob },
  ]),
  ...invalidFields.map((x) =>
    refused(
      'invalid_data',
      [{ table: 'people', id: 'invalid-person' }],
      put('people', 'invalid-person', { ...validAnn, ...x }),
    ),
  ),
  refused('invalid_data', undefined, put('people', 'invalid-person', { ...validAnn, rates: { usd: 'not-a-number' } })),
  commit(),
  refused(
    'invalid_data',
    [{ table: 'people', id: 'bob' }],
    patchSchema('people', [{ op: 'replace', path: '/properties/age/type', value: 'integer' }]),
  ),
  refused(
    'invalid_data',
    [{ table: 'people', id: 'bob' }],
    patchSchema('people', [{ op: 'remove', path: '/properties/score/oneOf/1' }]),
  ),
  refused(
    'invalid_data',
    [{ table: 'people', id: 'ann' }],
    patchSchema('people', [{ op: 'replace', path: '/properties/status/enum', value: ['old'] }]),
  ),
  migrate([{ op: 'cast', table: 'people', path: ['rates', '*'], to: 'string' }]),
  see(draft(), 'people', 'ann', { ...validAnn, rates: { usd: '2' } }),
]);

chain('one $id in two tables with different shapes: each validates its own rows', [
  table('counters', { $id: 'shared', ...obj({ count: num }) }),
  table('labels', { $id: 'shared', ...obj({ label: str }) }),
  put('counters', 'first', { count: 1 }),
  put('labels', 'first', { label: 'text' }),
  refused('invalid_data', undefined, put('counters', 'wrong-shape', { label: 'text' })),
  refused('invalid_data', undefined, put('labels', 'wrong-shape', { count: 1 })),
  rows(draft(), 'labels', { first: { label: 'text' } }),
]);
