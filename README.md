<div align="center">

# @revisium/engine

[![Quality Gate Status](https://sonarcloud.io/api/project_badges/measure?project=revisium_revisium-engine&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=revisium_revisium-engine)
[![Coverage](https://sonarcloud.io/api/project_badges/measure?project=revisium_revisium-engine&metric=coverage)](https://sonarcloud.io/summary/new_code?id=revisium_revisium-engine)
[![GitHub License](https://img.shields.io/badge/License-MIT-green.svg)](https://github.com/revisium/revisium-engine/blob/master/LICENSE)
[![GitHub Release](https://img.shields.io/github/v/release/revisium/revisium-engine)](https://github.com/revisium/revisium-engine/releases)
[![npm](https://img.shields.io/npm/v/@revisium/engine/alpha)](https://www.npmjs.com/package/@revisium/engine)

**Alpha.** A TypeScript library that keeps versioned, schema-checked JSON data in PostgreSQL. It runs in-process, with branches,
revisions and a Draft.

[**Overview**](docs/OVERVIEW.md) • [**Guide**](docs/GUIDE.md) • [**API reference**](docs/API.md) •
[**Plugins**](docs/OVERVIEW.md#plugins) • [**Audit**](docs/architecture/audit.md) • [**Export**](docs/EXPORT.md) •
[**Retention**](docs/RETENTION.md) • [**Operations**](docs/OPERATIONS.md) • [**Architecture**](docs/ARCHITECTURE.md) •
[**Storage**](docs/architecture/storage.md) • [**Revisions**](docs/architecture/revisions.md)

</div>

> [!WARNING]
> **This is an alpha release, not ready for production.** The API and the stored format may change between
> alphas, with no upgrade step. Install it with the `alpha` tag: `npm install @revisium/engine@alpha`. The `latest`
> tag is still the previous engine line (0.7.x).

## Installation

```bash
npm install @revisium/engine@alpha
```

Requirements:
- Node.js 24 or later (CI runs 26 and 24). The package is ESM only.
- PostgreSQL 17, with no extensions. Versions 14–16 are expected to work but are not tested
  ([Operations](docs/OPERATIONS.md#postgresql)).

## Usage

A small shop, end to end. Each step shows the call and, in a comment, what it returns.

```ts
import { create, audit, links, tableRefs, fieldRefs, formulas, files, system, s, type At } from '@revisium/engine';

// 1. The engine with the shipped plugins and the audit module.
const engine = create(process.env.DATABASE_URL!, [links, tableRefs, fieldRefs, formulas, files, system], {
  audit: audit({ level: 'edits' }), // 'edits': also who wrote each row
});
await engine.init(); // creates the engine's tables if they are missing

// 2. A project: one branch "main", whose Draft takes every write.
await engine.createProject('shop');
const shop = await engine.project('shop');
const draft: At = { branch: 'main', at: 'draft' };
const head: At = { branch: 'main', at: 'head' };

// 3. Schemas, written with the builder `s` (each is one JSON Schema document).
await shop.createTable('main', 'categories', s.table({ name: s.string().min(1) }));
await shop.createTable('main', 'products', s.table({
  title: s.string().min(1),
  category: s.link('categories'),            // a row id of categories; follows renames
  price: s.number().min(0).index(),          // a declared index
  qty: s.integer().default(0),
  total: s.number().formula('price * qty'),  // computed on every write and stored
}).search());                                // a full-text index

// 4. Rows. Every call through `ann` is recorded as hers.
const ann = shop.with({ actor: { id: 'ann' } });
await ann.put('main', 'categories', 'lighting', { name: 'Lighting' });
await ann.putMany('main', 'products', [
  { id: 'lamp', data: { title: 'Desk lamp', category: 'lighting', price: 20, qty: 3, total: 0 } },
  { id: 'bulb', data: { title: 'LED bulb', category: 'lighting', price: 4, qty: 10, total: 0 } },
]);
const lamp = await shop.get(draft, 'products', 'lamp');
// lamp.data: { title: 'Desk lamp', category: 'lighting', price: 20, qty: 3, total: 60 }

// 5. Queries: a filter and sort the price index serves, then full-text search.
const dear = await shop.query(draft, 'products', {
  where: { data: { path: 'price', gt: 3 } },
  orderBy: { data: { path: 'price', direction: 'desc' } },
});
// dear.items: lamp (20), then bulb (4)
const found = await shop.search(draft, 'led', { tables: ['products'] });
// found.items: the bulb, with table: 'products'

// 6. Commit: the Draft becomes a revision.
const first = await ann.commit('main', { message: 'First prices' });

// 7. Change a row and commit again; the old revision reads as it was.
await ann.put('main', 'products', 'lamp', { title: 'Desk lamp', category: 'lighting', price: 25, qty: 3, total: 0 });
await ann.commit('main', { message: 'Lamp at 25' });
const old = await shop.get({ rev: first.rev }, 'products', 'lamp');
// old.data.price: 20, old.data.total: 60

// 8. A branch: fork from Head, change a row there, merge it back into main's Draft, commit.
const bob = shop.with({ actor: { id: 'bob' } });
await bob.fork('sale', head);
await bob.put('sale', 'products', 'bulb', { title: 'LED bulb', category: 'lighting', price: 3, qty: 10, total: 0 });
await bob.commit('sale', { message: 'Bulb on sale' });
const merged = await bob.merge('main', { branch: 'sale', at: 'head' });
// merged.result: { changes: 1 }
await bob.commit('main', { message: 'Merge sale' });

// 9. A schema change: rename qty to stock and add sku. The dry run reports, then the save applies.
const stored = await shop.schema(draft, 'products');
const edit = s.edit(stored, (t) => t.move('qty', 'stock').add('sku', s.string().default('')));
const dry = await ann.setSchema('main', 'products', edit, { dry: true });
// dry.result.ops: a move of qty to stock, an add of sku; dry.result.changed: [2, 2], rows per op
await ann.setSchema('main', 'products', edit);
await ann.commit('main', { message: 'Stock and SKU' });
const bulb = await shop.get(head, 'products', 'bulb');
// bulb.data: { title: 'LED bulb', category: 'lighting', price: 3, stock: 10, total: 30, sku: '' }

// 10. A row's history, and who wrote it.
const changes = await shop.history(head, 'products', { id: 'bulb', fields: true });
// changes.items, newest first: the migration (qty, sku, stock), bob's merge (price, total), ann's add
const blame = await shop.audit.blame(head, 'products', 'bulb');
// blame.writer: { by: { id: 'bob' }, op: 'merge' } (a migration keeps the writer);
// blame.revision: { by: { id: 'ann' }, message: 'Stock and SKU' }

// 11. Export Head to a folder: a package another project can import.
const digest = await shop.export(head, './shop-export');
// digest: 'sha256:...'

// 12. Close: stops this instance's worker and closes the pool.
await engine.close();
```

Every write goes to the branch's Draft; `commit` turns it into a revision. A read takes a point: `{ branch, at: 'draft' }`,
`{ branch, at: 'head' }` or `{ rev }`. The [Guide](docs/GUIDE.md) shows each task with code, and the
[API reference](docs/API.md) lists every method and refusal code.

Beyond the example:
- Commit or revert part of a Draft, or a named change set.
- Shared definitions used by `$ref` across tables, versioned like tables.
- File fields: the row holds the descriptor, the host stores the bytes.
- Migrations and changes of many rows run as background jobs. Row edits can continue during a migration; an import
  or apply blocks Draft writes on its branch until it ends.
- Import, apply and retention; request ids, so that a retried call returns its first result and writes nothing again.

## Contributing

How the engine works is in [Architecture](docs/ARCHITECTURE.md); the code map, the layers and how to run the test suite
are in the [code map](docs/architecture/code-map.md). The internal plugin contract
is in [Plugins](docs/architecture/plugins.md).

## License

[MIT](https://github.com/revisium/revisium-engine/blob/master/LICENSE)
