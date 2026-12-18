#!/usr/bin/env bash
# Membuat rahasia di ./secrets (tidak menimpa yang sudah ada). Tidak ada rahasia yang dicetak ke layar
# kecuali password awal admin UI & akun docker, yang ditampilkan SEKALI saat dibuat.
set -euo pipefail
cd "$(dirname "$0")/.."

command -v openssl >/dev/null || { echo "openssl diperlukan" >&2; exit 1; }
command -v htpasswd >/dev/null || { echo "htpasswd diperlukan (apache2-utils / httpd-tools)" >&2; exit 1; }

DIR=secrets
umask 077
mkdir -p "$DIR"
chmod 700 "$DIR"

UI_SVC_USER="${REGISTRY_UI_USERNAME:-ui-service}"
DOCKER_USER="${1:-docker}"
ADMIN_USER="${2:-admin}"
rand() { openssl rand -base64 36 | tr -d '/+=\n' | cut -c1-32; }

# Berkas dipasang sebagai Docker secret (bind-mount) dan dibaca user 10001 di container -> mode 0444.
# Perlindungan di host: direktori ./secrets bermode 0700 (hanya pemilik yang bisa masuk).
put() { printf '%s' "$2" > "$DIR/$1"; chmod 0444 "$DIR/$1"; }

if [[ ! -f $DIR/session_secret ]]; then
  put session_secret "$(openssl rand -base64 48 | tr -d '\n')"
  echo "[+] secrets/session_secret dibuat"
fi

if [[ ! -f $DIR/registry_ui_password ]]; then
  put registry_ui_password "$(rand)"
  echo "[+] secrets/registry_ui_password dibuat (akun layanan UI -> registry: $UI_SVC_USER)"
fi

if [[ ! -f $DIR/registry_htpasswd ]]; then
  : > "$DIR/registry_htpasswd"
  htpasswd -B -C 12 -b -c "$DIR/registry_htpasswd" "$UI_SVC_USER" "$(cat "$DIR/registry_ui_password")" >/dev/null 2>&1
  DOCKER_PASS="$(rand)"
  htpasswd -B -C 12 -b "$DIR/registry_htpasswd" "$DOCKER_USER" "$DOCKER_PASS" >/dev/null 2>&1
  chmod 0444 "$DIR/registry_htpasswd"
  echo "[+] secrets/registry_htpasswd dibuat (bcrypt)"
  echo "    Akun docker push/pull:  $DOCKER_USER / $DOCKER_PASS   <-- catat sekarang, tidak disimpan"
fi

if [[ ! -f $DIR/ui_users.txt ]]; then
  ADMIN_PASS="$(rand)"
  HASH_LINE="$(printf '%s\n' "$ADMIN_PASS" | node app/src/tools/hash-password.js "$ADMIN_USER" admin)"
  put ui_users.txt "$HASH_LINE
"
  echo "[+] secrets/ui_users.txt dibuat"
  echo "    Login UI (admin):       $ADMIN_USER / $ADMIN_PASS   <-- catat sekarang, tidak disimpan"
fi

echo "Selesai. Tambah user UI lain: node app/src/tools/hash-password.js <user> <admin|viewer> >> secrets/ui_users.txt"
