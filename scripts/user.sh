#!/usr/bin/env bash
# Kelola akun DDR: SATU password dipakai untuk login UI dan docker login/push/pull.
# Menulis ke dua file sekaligus:
#   secrets/registry_htpasswd  (bcrypt)  -> docker login / push / pull
#   secrets/ui_users.txt       (scrypt)  -> login UI web
#
#   ./scripts/user.sh list
#   ./scripts/user.sh add    <user> [admin|viewer]   # tanpa role = viewer (atau role lama bila sudah ada di UI)
#   ./scripts/user.sh passwd <user>
#   ./scripts/user.sh del    <user> [-y]
#
# Password diketik sekali (tidak tampil), min 12 karakter, ASCII, maks 72 byte. Tidak lewat argumen/env.
# Jalankan sebagai pemilik ./secrets (mis. root atau sudo). Butuh: htpasswd, node.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077

SEC="${SECRETS_DIR:-secrets}"
REG="$SEC/registry_htpasswd"
UIU="$SEC/ui_users.txt"
SVC="${REGISTRY_UI_USERNAME:-}"
if [[ -z $SVC && -f .env ]]; then
  SVC="$(sed -n 's/^REGISTRY_UI_USERNAME=\([^# ]*\).*/\1/p' .env | tail -n1 || true)"
fi
SVC="${SVC:-ui-service}"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
PASS=""

die() { echo "Error: $*" >&2; exit 1; }

usage() {
  sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//' >&2
  exit 2
}

need_tools() {
  command -v htpasswd >/dev/null || die "htpasswd diperlukan (apt install apache2-utils)"
  command -v node >/dev/null || die "node diperlukan (untuk hash password UI)"
}

need_writable() {
  [[ -d $SEC ]] || die "Folder $SEC tidak ada"
  [[ -w $SEC ]] || die "Tidak bisa menulis ke $SEC (jalankan sebagai root / dengan sudo)"
  # File secret berstatus 444 (agar terbaca container). Kita hanya butuh hak ATAS FILE: pemilik atau root.
  local f
  for f in "$REG" "$UIU"; do
    if [[ -e $f && ! -O $f && $(id -u) != 0 ]]; then die "$f bukan milik Anda (jalankan sebagai root / dengan sudo)"; fi
  done
}

check_user() {
  [[ $1 =~ ^[A-Za-z0-9._@-]{1,64}$ ]] || die "Username hanya boleh huruf, angka, . _ @ - (maks 64 karakter)"
  [[ $1 != "$SVC" ]] || die "'$1' adalah akun internal UI -> registry, tidak boleh diubah dari sini"
}

has_user() { # file user
  [[ -f $1 ]] && awk -F: -v u="$2" '$0 !~ /^[[:space:]]*#/ && $1 == u { f = 1 } END { exit !f }' "$1"
}
in_reg() { has_user "$REG" "$1"; }
in_ui() { has_user "$UIU" "$1"; }

ui_role() {
  [[ -f $UIU ]] || return 0
  awk -F: -v u="$1" '$0 !~ /^[[:space:]]*#/ && $1 == u { print $2; exit }' "$UIU"
}

filter_out() { # file user -> isi file tanpa baris user (komentar tetap)
  [[ -f $1 ]] || return 0
  awk -F: -v u="$2" '{ if ($0 ~ /^[[:space:]]*#/ || $1 != u) print }' "$1"
}

count_admins() {
  awk -F: '$0 !~ /^[[:space:]]*#/ && $2 == "admin" { n++ } END { print n + 0 }' "$1"
}

names_of() {
  [[ -f $1 ]] || return 0
  awk -F: 'NF >= 2 && $0 !~ /^[[:space:]]*#/ { print $1 }' "$1"
}

read_password() { # $1 = username (untuk prompt)
  local p1 p2
  if [[ -t 0 ]]; then
    IFS= read -r -s -p "Password untuk $1 (min 12 karakter): " p1; echo >&2
    IFS= read -r -s -p "Ulangi password: " p2; echo >&2
    [[ $p1 == "$p2" ]] || die "Password tidak sama."
  else
    IFS= read -r p1 || true
  fi
  # Hitung & periksa per BYTE (locale C): rentang ' '..'~' hanya benar di locale C, dan bcrypt membatasi 72 byte
  local LC_ALL=C
  (( ${#p1} >= 12 )) || die "Password minimal 12 karakter."
  case $p1 in
    *[!\ -~]*) die "Password hanya boleh karakter ASCII yang tampak (tanpa huruf beraksen/emoji)." ;;
  esac
  (( ${#p1} <= 72 )) || die "Password maksimal 72 karakter (batas bcrypt)."
  PASS="$p1"
}

bcrypt_line() { # -> "user:hash"
  local out
  out="$(printf '%s\n' "$PASS" | htpasswd -i -n -B -C 12 "$1")" || die "htpasswd gagal"
  [[ $out == "$1":'$2'* ]] || die "Keluaran htpasswd tidak dikenali"
  printf '%s' "$out"
}

scrypt_hash() { # -> scrypt$N$r$p$salt$hash (format yang dipakai UI)
  local out
  out="$(printf '%s' "$PASS" | node --input-type=module -e "
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const { hashPassword } = await import(pathToFileURL(path.resolve('app/src/auth/passwords.js')).href);
process.stdout.write(await hashPassword(fs.readFileSync(0, 'utf8')));
")" || die "Gagal membuat hash password UI (cek node: node -v)"
  [[ $out == scrypt\$* ]] || die "Hash password UI tidak valid"
  printf '%s' "$out"
}

# Tulis DI TEMPAT (inode tetap sama) agar bind-mount di container ikut melihat perubahan.
# File secret bermode 444: lepas sementara (u+w), tulis, lalu pulihkan 444.
apply() { # target newcontent
  local t="$1" n="$2"
  if [[ -e $t ]]; then
    cp "$t" "$t.bak"
    chmod 600 "$t.bak"
    chmod u+w "$t"
    cat "$n" > "$t" || { chmod 444 "$t"; die "Gagal menulis $t (cadangan: $t.bak)"; }
  else
    : > "$t"
    cat "$n" > "$t"
  fi
  chmod 444 "$t"
}

finish() {
  cat <<'EOF'
Selesai.
- UI membaca perubahan akun otomatis (tanpa restart).
- Registry: biasanya ikut membaca file password yang baru. Bila `docker login` belum mengenali
  perubahan setelah beberapa detik, jalankan:  docker compose restart registry
- Cadangan versi sebelumnya: secrets/*.bak (hapus bila tidak diperlukan; berisi hash lama).
EOF
}

cmd_list() {
  local name r u note
  printf '%-24s %-10s %-10s %s\n' USER REGISTRY UI CATATAN
  { names_of "$REG"; names_of "$UIU"; } | sort -u | while IFS= read -r name; do
    r="-"; u="-"; note="ada di keduanya"
    in_reg "$name" && r="ya"
    in_ui "$name" && u="$(ui_role "$name")"
    if [[ $name == "$SVC" ]]; then note="akun internal UI -> registry (jangan diubah)"
    elif [[ $r == "-" ]]; then note="hanya UI: tidak bisa docker login (jalankan: add $name)"
    elif [[ $u == "-" ]]; then note="hanya registry: tidak bisa login UI (jalankan: add $name)"
    fi
    printf '%-24s %-10s %-10s %s\n' "$name" "$r" "$u" "$note"
  done
  echo
  echo "Catatan: daftar ini hanya menunjukkan keberadaan akun; kesamaan password tidak bisa diperiksa (hash berbeda)."
}

cmd_add() {
  local u="${1:-}" role="${2:-}" bl sh
  [[ -n $u ]] || usage
  check_user "$u"
  if in_reg "$u" && in_ui "$u"; then die "User '$u' sudah ada di registry dan UI. Ganti password dengan: $0 passwd $u"; fi
  if [[ -z $role ]]; then role="$(ui_role "$u")"; role="${role:-viewer}"; fi
  [[ $role == admin || $role == viewer ]] || die "Role harus admin atau viewer."
  need_tools; need_writable
  read_password "$u"
  bl="$(bcrypt_line "$u")"; sh="$(scrypt_hash)"
  filter_out "$REG" "$u" > "$TMP/reg"; printf '%s\n' "$bl" >> "$TMP/reg"
  filter_out "$UIU" "$u" > "$TMP/ui"; printf '%s:%s:%s\n' "$u" "$role" "$sh" >> "$TMP/ui"
  (( $(count_admins "$TMP/ui") >= 1 )) || die "UI belum punya admin. Buat admin dulu: $0 add <user> admin"
  apply "$REG" "$TMP/reg"; apply "$UIU" "$TMP/ui"
  echo "OK: '$u' (role UI: $role) disimpan di registry dan UI dengan password yang sama."
  finish
}

cmd_passwd() {
  local u="${1:-}" bl sh did=""
  [[ -n $u ]] || usage
  check_user "$u"
  if ! in_reg "$u" && ! in_ui "$u"; then die "User '$u' tidak ditemukan. Buat dengan: $0 add $u"; fi
  need_tools; need_writable
  read_password "$u"
  bl="$(bcrypt_line "$u")"; sh="$(scrypt_hash)"
  if in_reg "$u"; then
    filter_out "$REG" "$u" > "$TMP/reg"; printf '%s\n' "$bl" >> "$TMP/reg"
  fi
  if in_ui "$u"; then
    filter_out "$UIU" "$u" > "$TMP/ui"; printf '%s:%s:%s\n' "$u" "$(ui_role "$u")" "$sh" >> "$TMP/ui"
  fi
  if in_reg "$u"; then apply "$REG" "$TMP/reg"; did="registry"; fi
  if in_ui "$u"; then apply "$UIU" "$TMP/ui"; did="${did:+$did dan }UI"; fi
  echo "OK: password '$u' diganti di $did."
  if ! in_reg "$u" || ! in_ui "$u"; then
    echo "PERINGATAN: '$u' hanya ada di satu tempat. Agar bisa dipakai di UI dan docker, jalankan: $0 add $u"
  fi
  finish
}

cmd_del() {
  local u="${1:-}" yes="${2:-}" c
  [[ -n $u ]] || usage
  check_user "$u"
  if ! in_reg "$u" && ! in_ui "$u"; then die "User '$u' tidak ditemukan."; fi
  need_writable
  if [[ $yes != "-y" ]]; then
    [[ -t 0 ]] || die "Mode non-interaktif: tambahkan -y untuk konfirmasi."
    IFS= read -r -p "Hapus '$u' dari registry dan UI? Ketik nama user untuk konfirmasi: " c
    [[ $c == "$u" ]] || die "Dibatalkan."
  fi
  filter_out "$REG" "$u" > "$TMP/reg"
  filter_out "$UIU" "$u" > "$TMP/ui"
  if in_ui "$u" && (( $(count_admins "$TMP/ui") < 1 )); then die "Ditolak: '$u' adalah admin UI terakhir."; fi
  if in_reg "$u"; then apply "$REG" "$TMP/reg"; fi
  if in_ui "$u"; then apply "$UIU" "$TMP/ui"; fi
  echo "OK: '$u' dihapus dari registry dan UI."
  finish
}

case "${1:-}" in
  list) cmd_list ;;
  add) shift; cmd_add "$@" ;;
  passwd) shift; cmd_passwd "$@" ;;
  del) shift; cmd_del "$@" ;;
  *) usage ;;
esac
