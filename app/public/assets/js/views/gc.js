import { h, icon } from '../lib/dom.js';
import { commandBlock } from '../lib/ui.js';

export function gcView(content, ctx) {
  const svc = ctx.session.registryServiceName || 'registry';
  const hl = ctx.getHealth();
  const cfg = '/etc/distribution/config.yml';

  content.append(
    h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Garbage Collection'), h('p', null, 'Menghapus tag/manifest dari UI hanya melepas referensi. Ruang disk baru kembali setelah GC dijalankan.'))),
    h('div', { class: 'stack' },
      hl?.deleteEnabled === false
        ? h('div', { class: 'notice warn' }, icon('alert'), h('div', { class: 'body' }, h('b', null, 'Delete API nonaktif. '), 'Registry mengembalikan 405 pada DELETE. Set ', h('code', null, 'REGISTRY_STORAGE_DELETE_ENABLED=true'), ' lalu recreate container registry.'))
        : null,
      h('div', { class: 'notice' }, icon('info'), h('div', { class: 'body' },
        h('b', null, 'Jalankan di jendela perawatan. '), 'GC pada registry:3.1.4 tidak aman dijalankan bersamaan dengan push: layer yang sedang di-upload bisa terhapus. Hentikan push atau jadikan registry read-only terlebih dahulu.')),
      h('div', { class: 'card card-pad' }, h('ol', { class: 'steps' },
        h('li', null, h('h3', null, 'Hapus tag/manifest yang tidak dibutuhkan'), h('p', { class: 'dim' }, 'Gunakan halaman repository. Hapus manifest (digest) bila ingin seluruh tag pada digest itu hilang.')),
        h('li', null, h('h3', null, 'Simulasi (dry-run)'), h('p', { class: 'dim' }, 'Lihat blob yang akan dihapus tanpa menghapus apa pun.'),
          commandBlock('dry-run', `docker compose exec ${svc} registry garbage-collect --dry-run ${cfg}`)),
        h('li', null, h('h3', null, 'Jalankan GC & hapus manifest tak bertag'), h('p', { class: 'dim' }, 'Opsi --delete-untagged membersihkan manifest yang tidak lagi punya tag.'),
          commandBlock('garbage-collect', `docker compose exec ${svc} registry garbage-collect --delete-untagged ${cfg}`)),
        h('li', null, h('h3', null, 'Verifikasi ruang disk'), h('p', { class: 'dim' }, 'Bandingkan ukuran volume data sebelum dan sesudah.'),
          commandBlock('cek ukuran', `docker compose exec ${svc} du -sh /var/lib/registry`)))),
      h('div', { class: 'card card-pad stack sm' }, h('h3', null, 'Catatan'),
        h('ul', { class: 'dim' },
          h('li', null, 'Container registry di compose ini berjalan read-only; GC menulis ke volume data (/var/lib/registry) sehingga tetap berfungsi.'),
          h('li', null, 'Lokasi config default image: ', h('code', null, cfg), '.'),
          h('li', null, 'Skrip bantu: ', h('code', null, './scripts/gc.sh [--dry-run]'), ' — menjalankan langkah di atas dengan mode read-only sementara.'),
          h('li', null, 'Aksi hapus dari UI tercatat di Audit Log; GC dari CLI tidak tercatat di UI.')))));
  return null;
}
