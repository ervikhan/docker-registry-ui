#!/usr/bin/env bash
# Garbage collection registry:3.1.4 dengan mode read-only sementara (mencegah push saat GC).
#   ./scripts/gc.sh --dry-run     simulasi (tidak menghapus)
#   ./scripts/gc.sh               jalankan GC + --delete-untagged
set -euo pipefail
cd "$(dirname "$0")/.."

DRY=""
[[ "${1:-}" == "--dry-run" ]] && DRY="--dry-run"
DC=(docker compose)

echo "[1/4] Mengalihkan registry ke mode read-only (push/delete ditolak)…"
REGISTRY_CONFIG=config.readonly.yml "${DC[@]}" up -d --no-deps --force-recreate registry
for _ in $(seq 1 30); do
  [[ "$("${DC[@]}" ps --format '{{.Health}}' registry)" == "healthy" ]] && break
  sleep 2
done

restore() {
  echo "[4/4] Mengembalikan registry ke mode normal…"
  "${DC[@]}" up -d --no-deps --force-recreate registry
}
trap restore EXIT

echo "[2/4] Ukuran data sebelum:"
"${DC[@]}" exec -T registry du -sh /var/lib/registry || true

echo "[3/4] garbage-collect ${DRY:-(nyata)} --delete-untagged"
"${DC[@]}" exec -T registry registry garbage-collect ${DRY} --delete-untagged /etc/distribution/config.readonly.yml

echo "Ukuran data sesudah:"
"${DC[@]}" exec -T registry du -sh /var/lib/registry || true
