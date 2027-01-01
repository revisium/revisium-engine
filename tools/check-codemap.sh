#!/usr/bin/env bash
# Usage: check-codemap.sh   — fails when a code-map page (docs/architecture/code-map*.md) names a file that does not exist, or
# when a source file of the base, a plugin, the audit module or the root (src/index.ts) is named by no code-map page.
# A name matches a file by its path's end: `write.ts` and `rows/write.ts` both name `src/engine/data/rows/write.ts`.
set -euo pipefail
cd "$(dirname "$0")/.."
all=$(find . \( -path ./node_modules -o -path ./dist -o -path ./.git \) -prune -o -type f \( -name '*.ts' -o -name '*.sql' \) -print |
  sed -E 's#^\.##') # every file, as /src/engine/…, /tools/…
src=$(grep -E '^/src/(engine|extensions)/|^/src/index\.ts$' <<<"$all")
names=$(grep -ohE '[A-Za-z0-9_-][A-Za-z0-9_.-]*(/[A-Za-z0-9_.-]+)*\.(ts|sql)\b' docs/architecture/code-map*.md |
  sed -E 's#^(\.\./|\./)+##' | sort -u)
hits=$(awk -v names="$names" -v src="$src" '
  BEGIN { n = split(names, N, "\n"); s = split(src, S, "\n") }
  { F[++f] = $0 }
  END {
    for (i = 1; i <= n; i++) { ok = 0; for (j = 1; j <= f; j++) if (ends(F[j], N[i])) { ok = 1; break }
      if (!ok) print "named, no such file: " N[i] }
    for (j = 1; j <= s; j++) { ok = 0; for (i = 1; i <= n; i++) if (ends(S[j], N[i])) { ok = 1; break }
      if (!ok) print "in no code map: " substr(S[j], 2) }
  }
  function ends(path, name) { return substr(path, length(path) - length(name)) == "/" name }
' <<<"$all")
[ -z "$hits" ] || { echo "$hits"; echo "check:codemap: $(wc -l <<<"$hits") problems"; exit 1; }
echo 'check:codemap: every named file exists, every source file is named'
