import { EngineError, type Retention } from '../../foundation/types/index.ts';

const COUNTS = ['keepLast', 'keepFirst', 'keepHourly', 'keepDaily', 'keepWeekly', 'keepMonthly', 'keepYearly'];

// A policy keeps something by its own rules: counts are positive integers, keepWithin is '<n>h' or '<n>d'.
export function valid(p: Retention): Retention {
  const isPolicy =
    p && typeof p === 'object' && Object.keys(p).length > 0 && Object.entries(p).every(([k, v]) => validRule(k, v));
  if (!isPolicy) {
    throw new EngineError('unsupported', `not a retention policy: ${JSON.stringify(p)}`);
  }

  return p;
}

function validRule(k: string, v: unknown): boolean {
  if (k === 'keepWithin') {
    return /^[1-9]\d*[hd]$/.test(String(v));
  }

  return COUNTS.includes(k) && Number.isInteger(v) && (v as number) > 0;
}

export function storedPolicy(policy: Retention | 'off' | null): string | null {
  if (policy === null) {
    return null;
  }

  if (policy === 'off') {
    return JSON.stringify(policy);
  }

  return JSON.stringify(valid(policy));
}
