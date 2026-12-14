#!/usr/bin/env bash
# Run with DATABASE_URL set, before 0029 and again before any recovery.
# Restore only into an empty copy at the same migration version, with writers stopped:
# pg_restore --exit-on-error --single-transaction --data-only --dbname="$RESTORE_URL" history.dump
# Check counts and sample payouts before switching over. Reconcile writes since the snapshot.
# This archive contains sensitive KYC data when present. Keep it encrypted off-repo.
set -euo pipefail
umask 077
: "${DATABASE_URL:?set DATABASE_URL}"
output=${1:?usage: scripts/history-backup.sh /secure/path/history.dump}
tmp=$(mktemp -d -- "${output}.XXXXXX")
trap 'rm -f -- "$tmp/data" "$tmp/list"; rmdir -- "$tmp"' EXIT

# pg_dump allows unmatched -t names by default. The last five tables only exist
# after 0031/0032. Require the three pre-cutover tables before publishing.
pg_dump --dbname="$DATABASE_URL" --no-password --data-only --format=custom \
  -t public.match_history -t public.match_parties -t public.match_events \
  -t public.tournament_events -t public.tournament_records -t public.tournament_scan \
  -t public.kyc_sessions -t public.kyc_nullifiers --file="$tmp/data"
pg_restore --list "$tmp/data" > "$tmp/list"
for table in match_history match_parties match_events; do
  grep -Fq " TABLE DATA public $table " "$tmp/list" || { echo "Missing public.$table" >&2; exit 1; }
done
# Publish atomically without replacing an earlier backup.
ln -T -- "$tmp/data" "$output"
