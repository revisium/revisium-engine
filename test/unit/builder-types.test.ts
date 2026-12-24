// The builder's row types (`s.Infer`), checked by tsc only: every `Equal` holds and every line under @ts-expect-error
// is an error (tsc fails on an unused one). At run time nothing is called.
import { s, type File } from '../../src/schema/index.ts';

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const holds = <T extends true>(_?: T) => undefined;

const address = s.def('Address', { street: s.string(), zip: s.string().optional() });
const books = s.table({
  title: s.string(),
  status: s.enum(['draft', 'published']),
  edition: s.enum([1, 2]).nullable(),
  subtitle: s.string().optional(),
  author: s.link('authors'),
  holder: s.link(['authors', 'publishers']),
  cover: s.file(),
  home: address,
  branches: s.array(address),
  pages: s.integer(),
  words: s.integer().formula('pages * 300'),
  created: s.sys.createdAt(),
});
type Address = { street: string; zip?: string };
type Book = s.Infer<typeof books>;
holds<
  Equal<
    Book,
    {
      title: string;
      status: 'draft' | 'published';
      edition: 1 | 2 | null;
      subtitle?: string;
      author: string;
      holder: { table: string; row: string };
      cover: File;
      home: Address;
      branches: Address[];
      pages: number;
      readonly words: number;
      readonly created: string;
    }
  >
>();

export function writes(book: Book) {
  // @ts-expect-error a formula field is read-only
  book.words = 1;
  // @ts-expect-error an enum takes its values only
  book.status = 'lost';
  // @ts-expect-error a link of several tables is a pair
  book.holder = 'tolstoy';
  // @ts-expect-error a required member of a definition is required
  book.home = { zip: '0150' };
}

// Regression and feature tests (counted apart): kinds. A `$ref` replaces its node: a kind's use
// takes no constraint or default; only a scalar is computed.
export function refusedChainers() {
  // @ts-expect-error a formula's default is its result's, given before .formula()
  s.number().formula('1').default(2);
  // @ts-expect-error a link takes its options as arguments
  s.link('authors').min(1);
  // @ts-expect-error a formula computes a scalar
  s.array(s.string()).formula('[]');
}
