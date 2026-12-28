export const ID = 'x-id';
export const ORDER = 'x-order';
export const WITH = 'x-with';
export const PARAM = 'x-param';
export const PARAMS = 'x-params';
export const SLOT = 'x-slot';
export const INDEXES = 'x-indexes';
export const DEFINITION = 'x-definition';
export const LOCAL = '#/$defs/';

export const DIALECT = [ID, ORDER, INDEXES, WITH, PARAM, PARAMS];

export const isRef = (s: any) => typeof s?.$ref === 'string';

export const version = (s: any): unknown => s?.[DEFINITION]?.version;

export const listedOrder = (s: any): string[] => (Array.isArray(s[ORDER]) ? s[ORDER] : []);
