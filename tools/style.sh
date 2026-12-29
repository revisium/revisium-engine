#!/usr/bin/env bash
# Usage: style.sh fmt | fmt:check | lint   — the engine's formatter (oxfmt) and linter (oxlint, type-aware) over every
# TypeScript file of the repository: src, test, bench, tools and vitest.config.ts. The versions are the devDependencies.
# Config: .oxfmtrc.json (width 120, single quotes) and .oxlintrc.json.
set -euo pipefail
cd "$(dirname "$0")/.."
bin=node_modules/.bin
files=('src/**/*.ts' 'test/**/*.ts' 'bench/**/*.ts' 'tools/**/*.ts' vitest.config.ts)
dirs=(src test bench tools vitest.config.ts)
case "${1:?fmt | fmt:check | lint}" in
  fmt) "$bin/oxfmt" -c .oxfmtrc.json "${files[@]}" ;;
  fmt:check) "$bin/oxfmt" -c .oxfmtrc.json --check "${files[@]}" ;;
  lint) "$bin/oxlint" --type-aware -c .oxlintrc.json "${dirs[@]}" ;;
  *) echo "unknown: $1" >&2; exit 2 ;;
esac
