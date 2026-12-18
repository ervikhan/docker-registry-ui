# Private Docker Registry + Web UI

Registry Docker privat (`registry:3.1.4`) dengan Web UI ringan (Node.js tanpa dependensi), dirancang berada di belakang **Nginx** di host (TLS dihentikan di Nginx).

```
Docker client ──TLS──► Nginx ──► 127.0.0.1:${REGISTRY_BIND_PORT}  registry:3.1.4
Browser       ──TLS──► Nginx ──► 127.0.0.1:${UI_BIND_PORT}        registry-ui ──► http://registry:5000
```

## Tampilan
Screenshot diambil dari data demo (bukan data asli).

**Login**

![Login](docs/screenshots/login.png)

**Daftar repositori**

![Daftar repositori](docs/screenshots/repositories.png)

**Detail repositori (tag, digest, platform, ukuran)**

![Detail repositori](docs/screenshots/repository-detail.png)

## Fitur
- Registry dengan auth htpasswd (bcrypt), penghapusan tag/manifest diaktifkan.
- UI: daftar repositori/tag/detail image, hapus tag/manifest (khusus admin), log audit, GC.
- Keamanan UI: sesi bertanda tangan, CSRF, cek Origin/Host, rate limit, kunci login brute-force, validasi input (anti SSRF/traversal), header keamanan, tidak menampilkan nilai env image.
- Container hardened: `read_only`, `cap_drop: ALL`, `no-new-privileges`, secrets lewat Docker secret.

## Struktur
| Path | Isi |
|---|---|
| `docker-compose.yml` | Layanan `registry` dan `registry-ui` |
| `.env.example` | Contoh konfigurasi (salin ke `.env`) |
| `app/` | UI + BFF (`src/`), frontend (`public/`), tes (`test/`) |
| `registry/` | `config.yml` dan `config.readonly.yml` (dipakai saat GC) |
| `nginx/` | Contoh vhost: `registry.conf`, `registry-ui.conf`, `00-common.conf` |
| `scripts/` | `init-secrets.sh`, `gc.sh`, `verify.sh` |
| `secrets/` | Rahasia hasil `init-secrets.sh` (di-gitignore) |

## Prasyarat
Docker + Compose v2, Nginx, sertifikat TLS untuk dua hostname, `openssl`, `htpasswd` (apache2-utils / httpd-tools), dan Node ≥ 20.11 (untuk membuat hash password di host).

## Deploy
```bash
cp .env.example .env && chmod 600 .env
# edit: PUBLIC_URL, REGISTRY_PUBLIC_HOST, port bind, TRUST_PROXY/EDGE_SUBNET

./scripts/init-secrets.sh [user-docker] [user-admin-ui]
# Password awal ditampilkan SEKALI di layar — catat.

docker compose config -q      # validasi
docker compose up -d --build
```

Nginx: salin `nginx/*.conf` ke `/etc/nginx/conf.d/`, ganti `*.example.com` dan path sertifikat, lalu `nginx -t && nginx -s reload`.

Verifikasi end-to-end:
```bash
./scripts/verify.sh https://registry.example.com https://registry-ui.example.com [user-docker]
```

## Pemakaian
```bash
docker login registry.example.com
docker tag myimage registry.example.com/team/myimage:1.0
docker push registry.example.com/team/myimage:1.0
```

Tambah user UI (`admin` atau `viewer`):
```bash
node app/src/tools/hash-password.js <user> <admin|viewer> >> secrets/ui_users.txt
```

## Garbage collection
```bash
./scripts/gc.sh --dry-run   # simulasi
./scripts/gc.sh             # GC + --delete-untagged
```
Skrip menjalankan registry dalam mode read-only sementara (push/delete ditolak), lalu mengembalikannya ke mode normal.

## Konfigurasi penting (`.env`)
| Variabel | Fungsi |
|---|---|
| `PUBLIC_URL` | Origin UI; dipakai validasi Host/Origin dan cookie Secure |
| `REGISTRY_PUBLIC_HOST` | Host registry yang tampil di perintah docker di UI |
| `TRUST_PROXY` / `EDGE_SUBNET` | Peer tepercaya untuk `X-Forwarded-*`. Jangan isi `0.0.0.0/0` |
| `REQUIRE_HTTPS` | Tolak akses non-HTTPS (426). `false` hanya untuk uji lokal |
| `ALLOW_DELETE` | `false` = UI tidak bisa menghapus |
| `SESSION_TTL_MINUTES` / `SESSION_IDLE_MINUTES` | Masa berlaku sesi |
| `API_RATE_LIMIT` | Request per menit per IP ke `/api/*` |

## Tes
```bash
cd app && node --test test/*.test.js
```

## Catatan keamanan
- Jangan commit `.env` dan isi `secrets/` (sudah di-gitignore).
- Port registry dan UI hanya di-bind ke loopback; akses publik hanya lewat Nginx + TLS.
- Header keamanan diset oleh aplikasi; Nginx hanya menambah HSTS.
