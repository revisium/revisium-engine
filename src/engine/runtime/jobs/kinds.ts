// lane: `upkeep` jobs (a branch's history) run in order among themselves, beside its Draft jobs; `apart` (an index
// build) neither waits for nor holds back the others. stepped: one call per transaction, no generation. guarded: an
// unfinished one refuses Draft changes. listed: in a branch's job list (no caller holds a seal's id).
export type Traits = {
  lane: 'draft' | 'upkeep' | 'apart';
  stepped: boolean;
  cancellable: boolean;
  guarded: boolean;
  listed: boolean;
};

const DRAFT = { lane: 'draft', stepped: false, cancellable: true, guarded: true, listed: true } as const;

const TRAITS = {
  migrate: DRAFT,
  upgrade: DRAFT,
  patchMany: DRAFT,
  removeMany: DRAFT,
  import: DRAFT,
  apply: DRAFT,
  revert: DRAFT,
  // Its cause is written already: it only finishes.
  recompute: { ...DRAFT, cancellable: false },
  index: { ...DRAFT, lane: 'apart', cancellable: false, guarded: false },
  squash: { lane: 'upkeep', stepped: true, cancellable: false, guarded: false, listed: true },
  purge: { lane: 'draft', stepped: true, cancellable: false, guarded: true, listed: true },
  seal: { lane: 'upkeep', stepped: true, cancellable: false, guarded: false, listed: false },
  owner: { lane: 'upkeep', stepped: true, cancellable: false, guarded: false, listed: false },
} as const satisfies Record<string, Traits>;

export type KindName = keyof typeof TRAITS;

export type StepKindName = { [K in KindName]: (typeof TRAITS)[K]['stepped'] extends true ? K : never }[KindName];

// By the stored kind, which may be one this engine does not know.
export const KINDS: Record<string, Traits> = TRAITS;

export const isStepKind = (kind: string | undefined): boolean => !!KINDS[kind!]?.stepped;
