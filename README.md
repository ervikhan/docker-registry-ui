# DDR (Dinus Docker Registry)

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
docker compose up -d --build  # build image UI di mesin ini, lalu jalankan
```

Alternatif tanpa build di server tujuan: lihat [Build image UI & push](#build-image-ui--push-ke-registry-sendiri).

Nginx: salin `nginx/*.conf` ke `/etc/nginx/conf.d/`, ganti `*.example.com` dan path sertifikat, lalu `nginx -t && nginx -s reload`.

Verifikasi end-to-end:
```bash
./scripts/verify.sh https://registry.example.com https://registry-ui.example.com [user-docker]
```

## Build image UI & push ke registry sendiri
Image UI dibuat dari `app/Dockerfile` (multi-stage; tes dijalankan saat build, build gagal bila tes gagal). Image **tidak** ikut ada di repo, jadi build sekali di satu mesin yang punya Docker, push ke registry Anda, lalu server lain tinggal `pull`.

Arsitektur image mengikuti mesin tempat build. Build di mesin x86_64 menghasilkan image `amd64` (cocok untuk server x86). Build di Mac Apple Silicon menghasilkan `arm64`, yang tidak jalan di server x86 kecuali memakai `docker buildx build --platform linux/amd64`.

### 1. Build (di mesin build, mis. server-testing)
```bash
git clone https://github.com/ervikhan/docker-registry-ui.git && cd docker-registry-ui
# (atau `git pull` bila sudah ada)
sudo docker build -t private-registry-ui:1.0.0 --build-arg VERSION=1.0.0 app/
sudo docker images private-registry-ui     # pastikan image muncul
```
Perlu akses internet untuk menarik base image `node:22-alpine` dan `gcr.io/distroless/nodejs22-debian12`.

### 2. Tag & push ke registry Anda
```bash
REG=registry.example.com        # ganti dengan host registry Anda
sudo docker login $REG
sudo docker tag  private-registry-ui:1.0.0 $REG/private-registry-ui:1.0.0
sudo docker tag  private-registry-ui:1.0.0 $REG/private-registry-ui:latest   # opsional
sudo docker push $REG/private-registry-ui:1.0.0
sudo docker push $REG/private-registry-ui:latest
```
Cek hasilnya di UI (repo `private-registry-ui`) atau `curl -u user https://$REG/v2/_catalog`.

### 3. Pakai di server tujuan (tanpa build)
Di `.env` server tujuan:
```
UI_IMAGE=registry.example.com/private-registry-ui
UI_VERSION=1.0.0
```
Lalu:
```bash
sudo docker login registry.example.com     # sekali saja
sudo docker compose pull ui
sudo docker compose up -d --no-build       # --no-build: gagal jelas bila image tidak ada, tidak diam-diam build
```

### Deploy pertama kali (registry belum jalan)
Image UI disimpan di registry yang dijalankan compose yang sama, jadi urutannya:
1. Jalankan registry dulu: `docker compose up -d registry`.
2. Build, tag, dan push image UI (langkah 1-2 di atas).
3. Jalankan UI: `docker compose pull ui && docker compose up -d --no-build`.

Alternatif: pada deploy pertama cukup `docker compose up -d --build` di server itu (image dibuat lokal), lalu tag & push dari sana agar server lain bisa memakainya.

### Update versi
1. Naikkan `UI_VERSION` (mis. 1.0.1), build dengan `--build-arg VERSION=1.0.1` dan tag `:1.0.1`, push.
2. Ubah `UI_VERSION` di `.env` server, lalu `docker compose pull ui && docker compose up -d --no-build`.
3. Rollback: kembalikan `UI_VERSION` ke versi sebelumnya dan jalankan perintah yang sama.

## Pemakaian
```bash
docker login registry.example.com
docker tag myimage registry.example.com/team/myimage:1.0
docker push registry.example.com/team/myimage:1.0
```

Tambah user: lihat [Kelola akun](#kelola-akun-satu-password-untuk-ui-dan-docker).

## Kelola akun (satu password untuk UI dan docker)
Satu akun dipakai untuk **login UI** dan **`docker login` / push / pull**. Skrip `scripts/user.sh` meminta password sekali, lalu menulisnya ke dua file dengan hash masing-masing: `secrets/registry_htpasswd` (bcrypt, untuk registry) dan `secrets/ui_users.txt` (scrypt, untuk UI).

```bash
./scripts/user.sh list                  # daftar akun dan di mana saja ia terdaftar
./scripts/user.sh add budi              # user baru, role UI viewer (lihat saja)
./scripts/user.sh add admin2 admin      # user baru dengan role admin UI (bisa hapus + audit log)
./scripts/user.sh passwd budi           # ganti password (UI dan docker sekaligus)
./scripts/user.sh del budi              # hapus dari UI dan docker (minta ketik nama user)
```
- Password diketik sendiri (tidak tampil, tidak lewat argumen), minimal 12 karakter, hanya ASCII, maksimal 72 karakter.
- Jalankan dari folder proyek sebagai pemilik `secrets/` (mis. `root` atau `sudo`). Butuh `htpasswd` (apache2-utils) dan `node`.
- Akun internal `ui-service` (UI membaca registry) tidak bisa diubah lewat skrip ini.
- Skrip menolak menghapus admin UI terakhir dan membuat cadangan `secrets/*.bak` sebelum mengubah file.
- Akun lama yang hanya ada di salah satu file (mis. `docker` dari `init-secrets.sh`) tampil di `list` dengan catatan. Jalankan `add <user>` untuk menyamakannya dengan password baru.
- Perubahan terbaca UI otomatis. Bila `docker login` belum mengenali perubahan, jalankan `docker compose restart registry`.
- Jangan mengedit dua file itu dengan `htpasswd` langsung, karena password bisa tidak sama lagi.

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
