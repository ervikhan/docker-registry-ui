#!/usr/bin/env bash
# Pemeriksaan end-to-end lewat Nginx.
#   ./scripts/verify.sh https://registry.example.com https://registry-ui.example.com [docker-user]
# Password docker dibaca dari env REGISTRY_PASS atau prompt (tidak lewat argumen).
set -uo pipefail
REG="${1:?URL registry, mis. https://registry.example.com}"
UI="${2:?URL UI, mis. https://registry-ui.example.com}"
USER_="${3:-docker}"
PASS="${REGISTRY_PASS:-}"
[[ -z $PASS ]] && read -rsp "Password registry untuk $USER_: " PASS && echo

fail=0
check() { # nama, kondisi (0 = lulus)
  if [[ $2 -eq 0 ]]; then printf '  \033[32mPASS\033[0m  %s\n' "$1"; else printf '  \033[31mFAIL\033[0m  %s\n' "$1"; fail=1; fi
}
hdr() { curl -skI --max-time 15 "$@"; }

echo "== Registry ($REG)"
code=$(curl -sk -o /dev/null -w '%{http_code}' --max-time 15 "$REG/v2/")
check "GET /v2/ tanpa auth -> 401 (auth aktif)" $([[ $code == 401 ]]; echo $?)
hdr "$REG/v2/" | grep -qi '^docker-distribution-api-version: registry/2.0' ; check "header Docker-Distribution-Api-Version diteruskan" $?
hdr "$REG/v2/" | grep -qi '^www-authenticate: Basic' ; check "header WWW-Authenticate diteruskan" $?
code=$(curl -sk -o /dev/null -w '%{http_code}' --max-time 15 -u "$USER_:$PASS" "$REG/v2/")
check "GET /v2/ dengan kredensial -> 200" $([[ $code == 200 ]]; echo $?)
code=$(curl -sk -o /dev/null -w '%{http_code}' --max-time 15 -u "$USER_:$PASS" -X POST -H 'Content-Length: 0' "$REG/v2/verify-test/blobs/uploads/")
check "POST upload (202) — tidak 413/502" $([[ $code == 202 ]]; echo $?)
# batal upload yang baru dibuat
loc=$(curl -sk -D - -o /dev/null --max-time 15 -u "$USER_:$PASS" -X POST -H 'Content-Length: 0' "$REG/v2/verify-test/blobs/uploads/" | awk 'tolower($1)=="location:"{print $2}' | tr -d '\r')
[[ -n $loc ]] && { [[ $loc == http* ]] || loc="$REG$loc"; curl -sk -o /dev/null -u "$USER_:$PASS" -X DELETE "$loc"; }
# uji batas body: kirim 20 MiB — tidak boleh 413
head -c $((20*1024*1024)) /dev/zero > /tmp/verify-blob.$$
loc=$(curl -sk -D - -o /dev/null --max-time 15 -u "$USER_:$PASS" -X POST -H 'Content-Length: 0' "$REG/v2/verify-test/blobs/uploads/" | awk 'tolower($1)=="location:"{print $2}' | tr -d '\r')
[[ $loc == http* ]] || loc="$REG$loc"
code=$(curl -sk -o /dev/null -w '%{http_code}' --max-time 120 -u "$USER_:$PASS" -X PATCH -H 'Content-Type: application/octet-stream' --data-binary @/tmp/verify-blob.$$ "$loc")
rm -f /tmp/verify-blob.$$
check "PATCH 20 MiB -> 202 (tidak 413: client_max_body_size 0)" $([[ $code == 202 ]]; echo $?)
curl -sk -o /dev/null -u "$USER_:$PASS" -X DELETE "$loc"
hdr "$REG/v2/" | grep -qi '^strict-transport-security' ; check "HSTS ada (dari Nginx)" $?
n=$(hdr "$REG/v2/" | grep -ci '^x-content-type-options'); check "X-Content-Type-Options tidak ganda (jumlah=$n)" $([[ $n -le 1 ]]; echo $?)

echo "== Web UI ($UI)"
code=$(curl -sk -o /dev/null -w '%{http_code}' --max-time 15 "$UI/"); check "GET / -> 200" $([[ $code == 200 ]]; echo $?)
h=$(hdr "$UI/")
for k in content-security-policy x-content-type-options x-frame-options referrer-policy strict-transport-security; do
  c=$(grep -ci "^$k:" <<<"$h"); check "header $k tepat satu (=$c)" $([[ $c -eq 1 ]]; echo $?)
done
code=$(curl -sk -o /dev/null -w '%{http_code}' --max-time 15 "$UI/api/repositories"); check "API tanpa sesi -> 401" $([[ $code == 401 ]]; echo $?)
code=$(curl -sk -o /dev/null -w '%{http_code}' --max-time 15 "$UI/healthz"); check "/healthz tidak terekspos publik (404)" $([[ $code == 404 ]]; echo $?)
code=$(curl -sk -o /dev/null -w '%{http_code}' --max-time 15 -X POST -H 'Content-Type: application/json' -H 'Origin: https://evil.example' -d '{}' "$UI/api/login")
check "POST dari Origin asing ditolak (403)" $([[ $code == 403 ]]; echo $?)
code=$(curl -sk -o /dev/null -w '%{http_code}' --max-time 15 -H 'X-Forwarded-Proto: http' -H 'X-Forwarded-For: 6.6.6.6' "$UI/"); check "X-Forwarded-* palsu dari klien tidak merusak (200)" $([[ $code == 200 ]]; echo $?)
code=$(curl -sk -o /dev/null -w '%{http_code}' --max-time 15 -H 'Host: evil.example' --resolve "evil.example:443:$(getent hosts "${UI#https://}" 2>/dev/null | awk '{print $1; exit}')" "https://evil.example/" 2>/dev/null)
echo "  info  Host asing -> '${code:-000}' (diharapkan 000/444, tidak 200)"

echo
[[ $fail -eq 0 ]] && echo "SEMUA PEMERIKSAAN LULUS" || { echo "ADA PEMERIKSAAN GAGAL"; exit 1; }
