#!/usr/bin/env bash
set -euo pipefail

width="${1:?Expected a shard count}"
test "$width" = 4 || test "$width" = 16
path="benchmark-evidence/$width"
mkdir -p "$path/results"
bash scripts/hosted-release/run.sh unpack-runtime
for ((shard=0; shard<width; shard++)); do
  incoming="benchmark-results/benchmark-$width-$shard-$GITHUB_RUN_ATTEMPT"
  test -d "$incoming"
  mv "$incoming" "$path/results/shard-$shard"
done
dotnet tools/PayPlanner.TestShards/bin/Release/net9.0/PayPlanner.TestShards.dll verify \
  --manifest test-plan.json --manifest-sha "$EXPECTED_MANIFEST_SHA" --results-root "$path/results"
mv "$path/results/aggregate-qualification.json" test-plan.json test-plan.summary.json "$path/"
rm -- test-runtime.tar.gz
