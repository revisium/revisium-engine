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

  return String(x) !== (source.includes('.') ? source.replace(/\.?0+$/, '') : source);
}
