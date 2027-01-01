// A number a JavaScript number cannot hold exactly (beyond 2^53, too many digits) stays its JSON text.
export function exact(t: string | null): any {
  if (t === null) {
    return undefined;
  }

  return JSON.parse(t, (_: string, x: unknown, c?: { source: string }) => (lossy(x, c!.source) ? c!.source : x));
}

function lossy(x: unknown, source: string): boolean {
  if (typeof x !== 'number') {
    return false;
  }

  return String(x) !== (source.includes('.') ? withoutTrailingZeros(source) : source);
}

// The trailing zeros of a number's text, and the point before them; one pass from the end.
function withoutTrailingZeros(source: string): string {
  let end = source.length;
  while (end > 0 && source[end - 1] === '0') {
    end--;
  }
  if (end === source.length) {
    return source;
  }
  if (source[end - 1] === '.') {
    end--;
  }

  return source.slice(0, end);
}
