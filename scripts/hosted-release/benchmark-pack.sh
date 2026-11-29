#!/usr/bin/env bash
set -euo pipefail

width="${1:?Expected a shard count}"
test "$width" = 4 || test "$width" = 16
tool=tools/PayPlanner.TestShards/bin/Release/net9.0/PayPlanner.TestShards.dll
runtime=backend/PayPlanner.Api.Tests/bin/Release/net9.0

dotnet "$tool" discover --assembly "$runtime/PayPlanner.Api.Tests.dll" --manifest test-plan.json \
  --revision "$GITHUB_SHA" --shards "$width" --execution-profile bounded
printf 'manifest-sha=%s\n' "$(node -p "require('./test-plan.summary.json').ManifestSha256")" >> "$GITHUB_OUTPUT"
tar -czf test-runtime.tar.gz test-plan.json test-plan.summary.json "$runtime" "tools/PayPlanner.TestShards/bin/Release/net9.0"
node scripts/hosted-release/transfer.mjs seal test-runtime.tar.gz runtime
mkdir -p "benchmark-evidence/$width"
mv test-plan.json test-plan.summary.json "benchmark-evidence/$width/"
