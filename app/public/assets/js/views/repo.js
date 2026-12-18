import { api } from '../lib/api.js';
import { absTime, bytes, mediaTypeLabel, platformLabel, relTime, shortDigest } from '../lib/format.js';
import { clear, debounce, h, icon } from '../lib/dom.js';
import { commandBlock, digestChip, emptyState, errorNotice, openLayer, pagination, skeletons, toast } from '../lib/ui.js';

export function repoView(content, ctx, route) {
  const repo = route.repo;
  const host = ctx.session.registryHost;
  const canDelete = ctx.session.allowDelete;
  const q = { repo, q: '', sort: 'created', order: 'desc', page: 1, pageSize: 20 };
  let ctrl = null;
  let sortLimited = false;

  const listEl = h('div', { class: 'card' });
  const search = h('input', { class: 'input', type: 'search', placeholder: 'Filter tag…', 'aria-label': 'Filter tag', maxLength: 128, autocomplete: 'off' });
  const sortSel = h('select', { class: 'select', 'aria-label': 'Urutkan' },
    h('option', { value: 'created:desc' }, 'Terbaru dibuat'), h('option', { value: 'created:asc' }, 'Terlama dibuat'),
    h('option', { value: 'name:asc' }, 'Nama A → Z'), h('option', { value: 'name:desc' }, 'Nama Z → A'),
    h('option', { value: 'size:desc' }, 'Terbesar'), h('option', { value: 'size:asc' }, 'Terkecil'));
  const sizeSel = h('select', { class: 'select', 'aria-label': 'Jumlah per halaman' }, ...[10, 20, 50, 100].map((n) => h('option', { value: n, selected: n === q.pageSize }, `${n} / hal.`)));
  const summary = h('span', { class: 'badge' }, '…');

  content.append(
    h('div', { class: 'crumbs' }, h('a', { href: '#/repositories' }, 'Repositories'), icon('chevR'), h('span', null, repo)),
    h('div', { class: 'page-head' },
      h('div', null, h('h1', { class: 'mono', }, repo), h('p', null, summary)),
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn', type: 'button', onclick: () => load() }, icon('refresh'), 'Muat ulang')),
    h('div', { class: 'stack' },
      commandBlock('Pull image terbaru', `docker pull ${host}/${repo}:<tag>`),
      h('div', { class: 'toolbar' }, h('div', { class: 'search' }, icon('search'), search), h('span', { class: 'spacer' }), sortSel, sizeSel),
      listEl));

  function th(label, cls = '') { return h('th', { class: cls }, label); }

  async function load() {
    ctrl?.abort();
    ctrl = new AbortController();
    clear(listEl).append(h('div', { class: 'card-pad stack sm' }, ...skeletons(5, '')));
    try {
      const data = await api.tags(q, ctrl.signal);
      sortLimited = data.sortLimited;
      clear(summary).append(`${data.totalTags} tag`);
      clear(listEl);
      if (sortLimited) {
        listEl.append(h('div', { class: 'card-pad' }, h('div', { class: 'notice warn' }, icon('info'), h('div', { class: 'body' }, 'Repository besar: pengurutan dibatasi pada nama; detail (ukuran, platform) dimuat per halaman.'))));
      }
      if (!data.items.length) {
        listEl.append(q.q ? emptyState('search', 'Tag tidak ditemukan', `Tidak ada tag yang cocok dengan “${q.q}”.`) : emptyState('layers', 'Belum ada tag', 'Repository ini tidak memiliki tag. Mungkin semua tag sudah dihapus.'));
        return;
      }
      const rows = data.items.map((t) => h('tr', null,
        h('td', null, h('button', { class: 'tag-link mono', type: 'button', onclick: () => openDetail(t.tag) }, t.tag)),
        h('td', { class: 'hide-md' }, t.error ? h('span', { class: 'badge warn' }, 'manifest tidak terbaca') : digestChip(t.digest)),
        h('td', { class: 'hide-sm' }, platformChips(t)),
        h('td', null, t.size != null ? bytes(t.size) : '—'),
        h('td', { class: 'hide-sm', title: absTime(t.created) }, relTime(t.created)),
        h('td', { class: 'actions' },
          h('button', { class: 'btn sm ghost', type: 'button', onclick: () => openDetail(t.tag) }, 'Detail'))));
      listEl.append(
        h('div', { class: 'table-wrap' }, h('table', null,
          h('thead', null, h('tr', null, th('Tag'), th('Digest', 'hide-md'), th('Platform', 'hide-sm'), th('Ukuran'), th('Dibuat', 'hide-sm'), th(''))),
          h('tbody', null, ...rows))),
        pagination(data, (p) => { q.page = p; load(); }, 'tag'));
    } catch (err) {
      if (err.name === 'AbortError') return;
      clear(listEl).append(h('div', { class: 'card-pad' }, errorNotice(err, load)));
    }
  }

  function platformChips(t) {
    const ps = t.platforms || [];
    if (!ps.length) return h('span', { class: 'faint' }, '—');
    return h('div', { class: 'chips' },
      ...ps.slice(0, 3).map((p) => h('span', { class: 'badge' }, platformLabel(p))),
      ps.length > 3 ? h('span', { class: 'badge' }, `+${ps.length - 3}`) : null,
      t.kind === 'index' ? h('span', { class: 'badge accent' }, 'multi-arch') : null);
  }

  /* ------------------------------------------------------- detail drawer */
  async function openDetail(reference) {
    const layer = openLayer({ title: `${repo}:${reference}`, variant: 'drawer', body: h('div', { class: 'stack' }, ...skeletons(4)) });
    try {
      const d = await api.tag(repo, reference);
      layer.setBody(...detailBody(d, reference, layer));
    } catch (err) {
      layer.setBody(errorNotice(err));
    }
  }

  function kv(pairs) {
    return h('dl', { class: 'kv' }, ...pairs.filter(Boolean).flatMap(([k, v]) => [h('dt', null, k), h('dd', null, v)]));
  }

  function detailBody(d, reference, layer) {
    const isTag = !reference.startsWith('sha');
    const pullTag = isTag ? `${host}/${repo}:${reference}` : `${host}/${repo}@${reference}`;
    const sections = [];

    sections.push(h('section', null, h('div', { class: 'section-title' }, 'Ringkasan'), kv([
      ['Digest', digestChip(d.digest, true)],
      ['Media type', h('span', null, mediaTypeLabel(d.mediaType), ' ', h('span', { class: 'faint mono' }, d.mediaType))],
      ['Jenis', h('span', { class: 'badge accent' }, d.kind)],
      ['Ukuran total', d.size != null ? `${bytes(d.size)} (${d.size.toLocaleString('id-ID')} B)` : '—'],
      ['Dibuat', d.created ? `${absTime(d.created)} · ${relTime(d.created)}` : '—'],
      ['Platform', d.platforms.length ? h('div', { class: 'chips' }, ...d.platforms.map((p) => h('span', { class: 'badge' }, platformLabel(p)))) : '—'],
      d.kind !== 'index' ? ['Jumlah layer', String(d.layerCount)] : null,
      d.artifactType ? ['Artifact type', d.artifactType] : null,
      d.sameDigestTags ? ['Tag dengan digest sama', d.sameDigestTags.tags.length
        ? h('div', { class: 'chips' }, ...d.sameDigestTags.tags.map((t) => h('span', { class: 'badge mono' }, t)), d.sameDigestTags.complete ? null : h('span', { class: 'badge warn' }, 'tidak lengkap'))
        : '—'] : null,
    ])));

    sections.push(h('section', { class: 'stack sm' }, h('div', { class: 'section-title' }, 'Perintah'),
      commandBlock('docker pull', `docker pull ${pullTag}`),
      commandBlock('docker tag', `docker tag ${pullTag} ${host}/${repo}:<tag-baru>`),
      commandBlock('docker push', `docker push ${host}/${repo}:<tag-baru>`)));

    if (d.children.length) {
      sections.push(h('section', null, h('div', { class: 'section-title' }, `Manifest per platform (${d.children.length})`),
        h('div', { class: 'card table-wrap' }, h('table', null,
          h('thead', null, h('tr', null, h('th', null, 'Platform'), h('th', null, 'Digest'), h('th', null, 'Ukuran'))),
          h('tbody', null, ...d.children.map((c) => h('tr', null,
            h('td', null, c.attestation ? h('span', { class: 'badge' }, 'attestation') : platformLabel(c.platform) || '—'),
            h('td', null, digestChip(c.digest)),
            h('td', null, bytes(c.size)))))))));
    }

    if (d.config) {
      const c = d.config;
      sections.push(h('section', null, h('div', { class: 'section-title' }, 'Konfigurasi image'), kv([
        ['OS / Arsitektur', `${c.os}/${c.architecture}${c.variant ? `/${c.variant}` : ''}`],
        c.user ? ['User', h('code', null, c.user)] : ['User', h('span', { class: 'warn' }, 'root (default)')],
        c.workingDir ? ['Working dir', h('code', null, c.workingDir)] : null,
        c.entrypoint.length ? ['Entrypoint', h('code', null, JSON.stringify(c.entrypoint))] : null,
        c.cmd.length ? ['Cmd', h('code', null, JSON.stringify(c.cmd))] : null,
        c.exposedPorts.length ? ['Port', h('div', { class: 'chips' }, ...c.exposedPorts.map((p) => h('span', { class: 'badge mono' }, p)))] : null,
        c.volumes.length ? ['Volume', h('div', { class: 'chips' }, ...c.volumes.map((p) => h('span', { class: 'badge mono' }, p)))] : null,
        c.envNames.length ? ['Variabel env', h('div', { class: 'chips' }, ...c.envNames.map((p) => h('span', { class: 'badge mono' }, p)), h('span', { class: 'faint' }, '(nilai disembunyikan)'))] : null,
        c.author ? ['Author', c.author] : null,
        ...Object.entries(c.labels).slice(0, 12).map(([k, v]) => [`label: ${k}`, v]),
      ])));
    }

    if (d.layers.length) {
      sections.push(h('section', null, h('div', { class: 'section-title' }, `Layer (${d.layers.length})`),
        h('div', { class: 'card table-wrap' }, h('table', null,
          h('thead', null, h('tr', null, h('th', null, '#'), h('th', null, 'Digest'), h('th', null, 'Ukuran'))),
          h('tbody', null, ...d.layers.map((l, i) => h('tr', null, h('td', null, String(i + 1)), h('td', null, digestChip(l.digest)), h('td', null, bytes(l.size)))))))));
    }
    if (d.config?.history?.length) {
      sections.push(h('section', null, h('details', { class: 'raw' }, h('summary', null, `Riwayat build (${d.config.history.length})`),
        h('pre', null, d.config.history.map((x) => x.createdBy).join('\n')))));
    }
    sections.push(h('section', null, h('details', { class: 'raw' }, h('summary', null, 'Manifest mentah (JSON)'), h('pre', null, prettyJson(d.rawManifest)))));

    if (canDelete) sections.push(deleteZone(d, reference, layer, isTag));
    return sections;
  }

  const prettyJson = (t) => { try { return JSON.stringify(JSON.parse(t), null, 2); } catch { return t; } };

  function deleteZone(d, reference, layer, isTag) {
    const others = (d.sameDigestTags?.tags || []).filter((t) => t !== reference);
    const zone = h('section', { class: 'danger-zone' }, h('div', { class: 'section-title danger' }, 'Zona berbahaya'));
    if (isTag) {
      zone.append(
        h('p', { class: 'dim' }, 'Hapus tag melepas referensi tag ini saja. Data layer tetap di disk sampai garbage collection dijalankan.'),
        h('div', { class: 'row wrap' }, h('button', { class: 'btn danger', type: 'button', onclick: () => confirmDelete({ kind: 'tag', d, reference, layer, others }) }, icon('trash'), `Hapus tag “${reference}”`)));
    }
    if (d.digest) {
      zone.append(
        h('p', { class: 'dim' }, 'Hapus manifest (berdasarkan digest) menghapus SEMUA tag yang menunjuk digest ini.'),
        h('div', { class: 'row wrap' }, h('button', { class: 'btn danger', type: 'button', onclick: () => confirmDelete({ kind: 'manifest', d, reference, layer, others: d.sameDigestTags?.tags || [] }) }, icon('trash'), 'Hapus manifest (digest)')));
    }
    return zone;
  }

  function confirmDelete({ kind, d, reference, layer, others }) {
    const expected = kind === 'tag' ? `${repo}:${reference}` : `${repo}@${shortDigest(d.digest)}`;
    const input = h('input', { class: 'input mono', autocomplete: 'off', spellcheck: false, 'aria-label': 'Ketik konfirmasi', placeholder: expected });
    const go = h('button', { class: 'btn danger', type: 'button', disabled: true }, icon('trash'), kind === 'tag' ? 'Hapus tag' : 'Hapus manifest');
    const cancel = h('button', { class: 'btn', type: 'button' }, 'Batal');
    const warn = kind === 'manifest'
      ? h('div', { class: 'notice danger' }, icon('alert'), h('div', { class: 'body' }, h('b', null, 'Tidak dapat dibatalkan. '), others.length ? `Tag berikut akan hilang: ${others.join(', ')}.` : 'Semua tag yang menunjuk digest ini akan hilang.'))
      : h('div', { class: 'notice warn' }, icon('alert'), h('div', { class: 'body' }, others.length > 1 ? `Digest yang sama masih dipakai tag lain: ${others.filter((t) => t !== reference).join(', ')}.` : 'Ini satu-satunya tag untuk digest ini; image menjadi tidak ber-tag (dangling) hingga GC.'));
    const dlg = openLayer({
      title: kind === 'tag' ? 'Hapus tag?' : 'Hapus manifest?',
      body: h('div', { class: 'stack sm' }, warn, h('p', null, 'Ketik ', h('code', null, expected), ' untuk mengonfirmasi:'), input),
      footer: [cancel, go],
    });
    input.addEventListener('input', () => { go.disabled = input.value !== expected; });
    cancel.addEventListener('click', dlg.close);
    go.addEventListener('click', async () => {
      go.disabled = true;
      try {
        if (kind === 'tag') await api.deleteTag(repo, reference, input.value);
        else await api.deleteManifest(repo, d.digest, input.value);
        toast(`Terhapus: ${expected}`);
        dlg.close();
        layer.close();
        load();
      } catch (err) {
        toast(err.message, 'err');
        go.disabled = input.value !== expected;
      }
    });
  }

  search.addEventListener('input', debounce(() => { q.q = search.value.trim(); q.page = 1; load(); }, 250));
  sortSel.addEventListener('change', () => { [q.sort, q.order] = sortSel.value.split(':'); q.page = 1; load(); });
  sizeSel.addEventListener('change', () => { q.pageSize = Number(sizeSel.value); q.page = 1; load(); });
  load();
  return () => ctrl?.abort();
}
