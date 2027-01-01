import { pathText, rename, type PathStep } from '@revisium/formula';
import { rewith, type Ctx } from '../../../contract.ts';
import { KEYWORD, REF } from '../model/kind.ts';
import { parsed, readsOf } from '../model/language.ts';

// A table read backwards is renamed in the expressions that read it, in the schema of a table or its definition.
export async function renameReadTable(ctx: Ctx, from: string, to: string) {
  const renamed = (expression: string) => renamedTable(expression, from, to);
  const docs = new Set(
    (await ctx.tables()).flatMap((t) =>
      t.nodes
        .filter((n) => KEYWORD in n.schema && renamed(n.schema[KEYWORD].expression) !== n.schema[KEYWORD].expression)
        .map((n) => n.owner ?? t.name),
    ),
  );
  for (const d of docs) {
    await ctx.setSchema(d, (raw) => rewith(raw, [REF], (a) => ({ ...a, expression: renamed(a.expression) })));
  }
}

// A renamed table, in the `@referrers(…)` of an expression. Those reads do not depend on the place of the formula.
function renamedTable(text: string, from: string, to: string): string {
  const referrers = (table: string, path: readonly PathStep[]) =>
    `@referrers(${pathText([{ kind: 'field', name: table }, ...path])})`;
  const moves = readsOf(text).flatMap(({ origin: o }) =>
    o.kind === 'referrers' && o.table === from ? [{ from: referrers(from, o.path), to: referrers(to, o.path) }] : [],
  );
  if (!moves.length) {
    return text;
  }
  const out = rename(parsed(text), { moves });

  return out.ok ? out.tree.source : text;
}
