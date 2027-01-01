#!/usr/bin/env bash
# Usage: check-names.sh   — fails when the engine code (sources, tests, benches, tools, the package and its configs) names
# research or process: experiment numbers and folders, design and result documents, gate and finding ids, fix and slice
# names, reviewers, private paths, any `poc` name (the docs too). Kept on purpose: the test invariant ids I1–I10 and
# A1–A7, quoted test data such as 'Q1', plugin storage owners (an API term), the module group names.
set -euo pipefail
cd "$(dirname "$0")/.."
poc='\b(?i:poc)(?![a-z])'
bad="$poc"'|\b\d\d-[a-z]{3,}|\b\d\d [A-Z]\b|RESULT|DESIGN|DECISION|QUESTION\.md|POLICY\.md|design-\w+\.md|§'
bad+='|\bG-[A-Z]\b|(?<!\x27)\b[B-HJ-Z]\d{1,2}[a-z]?\b|\b[Ff](ix|IX) ?\d|\b(slice|stage|step|phase|iter)[- ]\d|\b[Ss]lices? \d'
bad+='|Astra|Fable|[Tt]he owner (decided|accepted|ruled|asked)|Fixes and stages|/tmp/claude|/home/\w|[А-яЁё]'
bad+='|readability/|tests-rebuild|refactor-0\d|research'
files=$(find src test bench -type f \( -name '*.ts' -o -name '*.sql' -o -name '*.json' -o -name '*.sh' \) \
  ! -path '*/random/failures/*')
configs=(package.json docker-compose.yml pnpm-workspace.yaml tsconfig.json tsconfig.build.json .oxfmtrc.json .oxlintrc.json
  .gitignore .dependency-cruiser.cjs .github/workflows/{ci,nightly}.yml .github/actions/postgres/action.yml
  vitest.config.ts sonar-project.properties)
tools=(tools/sql-gate.ts tools/{style,check-codemap}.sh tools/copy-sql.mjs)
docs=$(find . \( -path ./node_modules -o -path ./dist -o -path ./.git \) -prune -o -name '*.md' -print)
hits=$({ grep -nP "$bad" $files "${configs[@]}" "${tools[@]}"; grep -nP "$poc" $docs; } || true)
[ -z "$hits" ] || { echo "$hits"; echo "check:names: $(wc -l <<<"$hits") research or process references"; exit 1; }
echo 'check:names: no research or process references'
