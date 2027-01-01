// The order of values read: no value first, texts by code point as the language compares them, other values by `<`.
export function compareValues(a: unknown, b: unknown): number {
  if (isEmpty(a) || isEmpty(b)) {
    return Number(!isEmpty(a)) - Number(!isEmpty(b));
  }
  if (typeof a === 'string' && typeof b === 'string') {
    return compareTexts(a, b);
  }

  return compareScalars(a as number, b as number);
}

function isEmpty(v: unknown): boolean {
  return v === null || v === undefined;
}

function compareTexts(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length && a.charCodeAt(i) === b.charCodeAt(i)) {
    i++;
  }
  if (i === a.length || i === b.length) {
    return Math.sign(a.length - b.length);
  }

  return Math.sign(unitRank(a.charCodeAt(i)) - unitRank(b.charCodeAt(i)));
}

// A surrogate half ranks after every other code unit: UTF-16 text in code point order.
function unitRank(unit: number): number {
  return unit >= 0xd800 && unit <= 0xdfff ? unit + 0x10000 : unit;
}

function compareScalars(a: number, b: number): number {
  if (a < b) {
    return -1;
  }

  return a > b ? 1 : 0;
}
