export type Actor = { id: string };

export type Call = { request?: string; expectDraft?: string; actor?: Actor };

export type DraftInfo = { version: string; changes: boolean };

export type Hook = (call: {
  project: string;
  op: string;
  args: unknown[];
  actor?: Actor;
}) => boolean | Promise<boolean>;
