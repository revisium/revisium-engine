#!/usr/bin/env bash
# Usage: clean.sh   — fails when the engine code (sources, tests, benches, tools, the package and its configs) names
# research or process: experiment numbers and folders, design and result documents, gate and finding ids, fix and slice
# names, reviewers, private paths, any `poc` name (the docs too). Kept on purpose: the test invariant ids I1–I10 and
# A1–A7, quoted test data such as 'Q1', plugin storage owners (an API term), the folder of the lowest module group
# (`foundation/`).
set -euo pipefail
cd "$(dirname "$0")/.."
poc='\b(?i:poc)(?![a-z])'
bad="$poc"'|\b\d\d-[a-z]{3,}|\b\d\d [A-Z]\b|RESULT|DESIGN|DECISION|QUESTION\.md|POLICY\.md|design-\w+\.md|§'
bad+='|\bG-[A-Z]\b|(?<!\x27)\b[B-HJ-Z]\d{1,2}[a-z]?\b|\b[Ff](ix|IX) ?\d|\b(slice|stage|step|phase|iter)[- ]\d|\b[Ss]lices? \d'
bad+='|Astra|Fable|[Tt]he owner (decided|accepted|ruled|asked)|Fixes and stages|/tmp/claude|/home/\w|[А-яЁё]'
bad+='|readability/|tests-rebuild|refactor-0\d|research|foundation(?!/)'
files=$(find src test bench -type f \( -name '*.ts' -o -name '*.sql' -o -name '*.json' -o -name '*.sh' \) \
  ! -path '*/random/failures/*')
configs=(package.json docker-compose.yml pnpm-workspace.yaml tsconfig.json tsconfig.build.json .oxfmtrc.json .oxlintrc.json
  .gitignore .dependency-cruiser.cjs .github/workflows/ci.yml)
tools=(tools/{test,sql-gate,structure,structure-probes}.ts tools/{line-count,style,codemap}.sh tools/copy-sql.mjs)
docs=$(find . \( -path ./node_modules -o -path ./dist -o -path ./.git \) -prune -o -name '*.md' -print)
hits=$({ grep -nP "$bad" $files "${configs[@]}" "${tools[@]}"; grep -nP "$poc" $docs; } || true)
[ -z "$hits" ] || { echo "$hits"; echo "clean: $(wc -l <<<"$hits") research or process references"; exit 1; }
echo 'clean: no research or process references'
