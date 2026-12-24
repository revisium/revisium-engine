// Delta debugging over the action list: halves, quarters, ... then single actions, kept while the failure keeps its
// signature (action kind and mismatch kind). At most 200 replays or 2 minutes.
import type { Act } from '../dsl/actions.ts';

export async function shrink(acts: Act[], sig: string, fails: (acts: Act[]) => Promise<string | undefined>) {
  const until = Date.now() + 120_000;
  let replays = 0;
  for (let n = 2; acts.length > 1 && replays < 200 && Date.now() < until;) {
    const size = Math.ceil(acts.length / n);
    let cut = false;
    for (let i = 0; i < acts.length && replays < 200 && Date.now() < until; i += size) {
      const rest = [...acts.slice(0, i), ...acts.slice(i + size)];
      replays++;
      if ((await fails(rest)) === sig) {
        acts = rest;
        cut = true;
        i -= size;
      }
    }
    if (!cut && size === 1) break;
    if (!cut) n = Math.min(n * 2, acts.length);
  }
  return { acts, replays };
}
