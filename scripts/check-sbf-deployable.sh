#!/usr/bin/env bash
# Proves, without sending anything, that a cluster's loader would accept the built programs: runs Agave's own
# deploy-time checks (scripts/sbf-deploy-verify) on target/deploy/*.so at the feature set the cluster has active now.
# A feature the tool's Agave version does not know is not applied: keep scripts/sbf-deploy-verify/Cargo.toml on the
# version the cluster runs (`solana cluster-version`).
# usage: check-sbf-deployable.sh [rpc url] [file.so ...]    (default: https://api.devnet.solana.com, target/deploy/*.so)
set -euo pipefail
cd "$(dirname "$0")/.."
url=${1:-https://api.devnet.solana.com}
[ $# -gt 0 ] && shift
files=("$@")
[ ${#files[@]} -gt 0 ] || files=(target/deploy/*.so)
export TMPDIR="${TESORO_TMPDIR:-$HOME/.cache/tesoro-tmp}"
mkdir -p "$TMPDIR"
(cd scripts/sbf-deploy-verify && cargo build --release --locked --quiet)
tool=scripts/sbf-deploy-verify/target/release/sbf-deploy-verify
active=$(mktemp "$TMPDIR/tesoro-features.XXXXXX")
"$tool" features | python3 scripts/sbf-deploy-verify/active-features.py "$url" > "$active"
"$tool" check "$active" "${files[@]}"
rm -f "$active"
