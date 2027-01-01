import type { Plugin } from '../../contract.ts';
import { linksApi, type LinksApi } from './api.ts';
import { FIELD_REF, LINK, LINK_PAIR, TABLE_REF } from './kinds.ts';

export const links: Plugin<LinksApi> = {
  keyword: 'x-link',
  edge: 'value',
  kinds: { 'builtin:Link': LINK, 'builtin:LinkPair': LINK_PAIR },
  api: linksApi,
};

export const tableRefs: Plugin = {
  keyword: 'x-table',
  edge: 'table',
  kinds: { 'builtin:TableRef': TABLE_REF },
};

export const fieldRefs: Plugin = {
  keyword: 'x-field',
  edge: 'field',
  kinds: { 'builtin:FieldRef': FIELD_REF },
};
