import { RegistryError } from './client.js';
import { assertDigest, assertRepo, assertTag, isDigest } from './validate.js';
import { TtlCache, clampInt, mapLimit, naturalCompare, truncate } from '../util.js';

const ATTESTATION_REF = 'vnd.docker.reference.type';
const CONFIG_TYPES = new Set([
  'application/vnd.docker.container.image.v1+json',
  'application/vnd.oci.image.config.v1+json',
]);
const MAX_CHILDREN_FETCH = 12;
const CONCURRENCY = 8;

function platformOf(p) {
  if (!p || typeof p !== 'object') return null;
  return {
    os: truncate(p.os || 'unknown', 32),
    architecture: truncate(p.architecture || 'unknown', 32),
    variant: p.variant ? truncate(p.variant, 32) : null,
  };
}

const sumSizes = (items) => items.reduce((acc, x) => acc + (Number.isFinite(x?.size) ? x.size : 0), 0);

/**
 * Lapisan layanan: menggabungkan panggilan klien registry menjadi data siap-UI
 * (paginasi, filter, sort, ringkasan manifest) dengan cache TTL pendek.
 */
export function createRegistryService({ client, config }) {
  const lists = new TtlCache({ ttlMs: config.cacheTtlMs, max: 2000 });
  // Ringkasan per digest bersifat immutable -> cache lebih lama.
  const summaries = new TtlCache({ ttlMs: 10 * 60_000, max: 5000 });

  async function buildSummary(repo, manifest, depth = 0) {
    const json = manifest.json;
    const mediaType = json.mediaType || manifest.mediaType || 'unknown';
    const base = {
      digest: manifest.digest,
      mediaType,
      kind: 'unknown',
      size: null,
      created: null,
      platforms: [],
      layerCount: 0,
      artifactType: json.artifactType ? truncate(json.artifactType, 200) : null,
    };

    if (Array.isArray(json.manifests)) {
      const children = json.manifests.filter((m) => m && isDigest(m.digest));
      const real = children.filter((m) => m.platform && m.platform.os !== 'unknown');
      base.kind = 'index';
      base.platforms = real.map((m) => platformOf(m.platform));
      base.layerCount = 0;
      if (depth === 0) {
        const fetched = await mapLimit(real.slice(0, MAX_CHILDREN_FETCH), 4, async (c) => {
          const cm = await client.getManifest(repo, c.digest);
          return buildSummary(repo, cm, 1);
        });
        const ok = fetched.filter(Boolean);
        base.size = ok.length ? sumSizes(ok) : null;
        base.created = ok.map((s) => s.created).filter(Boolean).sort().at(-1) || null;
        base.layerCount = ok.reduce((a, s) => a + s.layerCount, 0);
      }
      return base;
    }

    if (Array.isArray(json.layers)) {
      base.layerCount = json.layers.length;
      base.size = (Number.isFinite(json.config?.size) ? json.config.size : 0) + sumSizes(json.layers);
      if (json.config && CONFIG_TYPES.has(json.config.mediaType) && isDigest(json.config.digest)) {
        base.kind = 'image';
        try {
          const cfg = await client.getConfigBlob(repo, json.config.digest);
          base.created = typeof cfg.created === 'string' ? cfg.created : null;
          base.platforms = [platformOf({ os: cfg.os, architecture: cfg.architecture, variant: cfg.variant })];
        } catch {
          /* config tidak wajib untuk ringkasan */
        }
      } else {
        base.kind = 'artifact';
      }
    }
    return base;
  }

  async function summarize(repo, reference) {
    const head = await client.headManifest(repo, reference);
    return summaries.get(`${repo}@${head.digest}`, async () => {
      const m = await client.getManifest(repo, head.digest);
      return buildSummary(repo, { ...m, digest: head.digest });
    });
  }

  const tagNames = (repo) => lists.get(`names:${repo}`, () => client.tags(repo));

  async function tagNamesOrEmpty(repo) {
    try {
      return await tagNames(repo);
    } catch (err) {
      if (err instanceof RegistryError && err.code === 'NOT_FOUND') return [];
      throw err;
    }
  }

  /** Semua tag dengan ringkasan (hanya bila jumlahnya <= tagEnrichMax). */
  const enrichedAll = (repo, names) =>
    lists.get(`enriched:${repo}`, async () => {
      const rows = await mapLimit(names, CONCURRENCY, async (tag) => ({ tag, ...(await summarize(repo, tag)) }));
      return rows.map((r, i) => r ?? { tag: names[i], error: true });
    });

  function paginate(items, page, pageSize) {
    const total = items.length;
    const pages = Math.max(1, Math.ceil(total / pageSize));
    const p = Math.min(Math.max(1, page), pages);
    return { total, pages, page: p, pageSize, items: items.slice((p - 1) * pageSize, p * pageSize) };
  }

  return {
    async listRepositories({ q = '', sort = 'name', order = 'asc', page = 1, pageSize = 24 }) {
      const { names, truncated } = await lists.get('catalog', () => client.catalog(config.maxRepos));
      const needle = q.trim().toLowerCase();
      let filtered = needle ? names.filter((n) => n.toLowerCase().includes(needle)) : [...names];
      filtered.sort(naturalCompare);
      if (order === 'desc') filtered.reverse();
      const pg = paginate(filtered, clampInt(page, 1, 1, 1e6), clampInt(pageSize, 24, 1, 100));
      const items = await mapLimit(pg.items, CONCURRENCY, async (name) => {
        try {
          const tags = await tagNamesOrEmpty(name);
          return { name, tagCount: tags.length };
        } catch {
          return { name, tagCount: null };
        }
      });
      pg.items = items.map((it, i) => it ?? { name: pg.items[i], tagCount: null });
      return { ...pg, totalRepositories: names.length, truncated, sort: 'name', order };
    },

    async listTags(repo, { q = '', sort = 'created', order = 'desc', page = 1, pageSize = 20 }) {
      assertRepo(repo);
      const names = await tagNames(repo);
      const needle = q.trim().toLowerCase();
      const filtered = needle ? names.filter((n) => n.toLowerCase().includes(needle)) : names;
      const size = clampInt(pageSize, 20, 1, 100);
      const pageNo = clampInt(page, 1, 1, 1e6);
      const dir = order === 'asc' ? 1 : -1;

      if (names.length <= config.tagEnrichMax) {
        const all = await enrichedAll(repo, names);
        const byName = new Map(all.map((r) => [r.tag, r]));
        const rows = filtered.map((n) => byName.get(n) ?? { tag: n, error: true });
        const keyed = {
          name: (a, b) => naturalCompare(a.tag, b.tag),
          created: (a, b) => String(a.created ?? '').localeCompare(String(b.created ?? '')),
          size: (a, b) => (a.size ?? -1) - (b.size ?? -1),
        };
        const effective = keyed[sort] ? sort : 'created';
        rows.sort((a, b) => dir * keyed[effective](a, b) || naturalCompare(a.tag, b.tag));
        return { ...paginate(rows, pageNo, size), totalTags: names.length, sort: effective, order, sortLimited: false };
      }

      const sorted = [...filtered].sort(naturalCompare);
      if (order === 'desc') sorted.reverse();
      const pg = paginate(sorted, pageNo, size);
      const rows = await mapLimit(pg.items, CONCURRENCY, async (tag) => ({ tag, ...(await summarize(repo, tag)) }));
      pg.items = rows.map((r, i) => r ?? { tag: pg.items[i], error: true });
      return { ...pg, totalTags: names.length, sort: 'name', order, sortLimited: true };
    },

    /** Tag lain yang menunjuk digest yang sama (penting sebelum menghapus manifest). */
    async tagsForDigest(repo, digest) {
      assertRepo(repo);
      assertDigest(digest);
      const names = await tagNamesOrEmpty(repo);
      const limited = names.slice(0, config.tagEnrichMax);
      const heads = await mapLimit(limited, CONCURRENCY, (t) => client.headManifest(repo, t));
      const tags = limited.filter((t, i) => heads[i]?.digest === digest);
      return { tags, complete: names.length <= config.tagEnrichMax && heads.every(Boolean) };
    },

    async tagDetail(repo, reference) {
      assertRepo(repo);
      const manifest = await client.getManifest(repo, reference);
      const summary = await buildSummary(repo, manifest);
      const json = manifest.json;

      const detail = {
        repository: repo,
        reference,
        ...summary,
        schemaVersion: json.schemaVersion ?? null,
        annotations: pickMap(json.annotations, 30),
        layers: [],
        children: [],
        config: null,
        rawManifest: truncate(manifest.text, 200_000),
      };

      if (Array.isArray(json.layers)) {
        detail.layers = json.layers.slice(0, 500).map((l) => ({
          digest: isDigest(l?.digest) ? l.digest : null,
          size: Number.isFinite(l?.size) ? l.size : null,
          mediaType: truncate(l?.mediaType || '', 120),
        }));
        detail.configDescriptor = json.config
          ? { digest: json.config.digest, size: json.config.size ?? null, mediaType: truncate(json.config.mediaType || '', 120) }
          : null;
        if (json.config && CONFIG_TYPES.has(json.config.mediaType) && isDigest(json.config.digest)) {
          try {
            detail.config = shapeConfig(await client.getConfigBlob(repo, json.config.digest));
          } catch {
            detail.config = null;
          }
        }
      }
      if (Array.isArray(json.manifests)) {
        detail.children = json.manifests.slice(0, 100).map((m) => ({
          digest: isDigest(m?.digest) ? m.digest : null,
          size: Number.isFinite(m?.size) ? m.size : null,
          mediaType: truncate(m?.mediaType || '', 120),
          platform: platformOf(m?.platform),
          attestation: Boolean(m?.annotations?.[ATTESTATION_REF]),
        }));
      }
      return detail;
    },

    async deleteTag(repo, tag) {
      assertRepo(repo);
      assertTag(tag);
      await client.deleteTag(repo, tag);
      this.invalidate(repo);
    },

    async deleteManifest(repo, digest) {
      assertRepo(repo);
      assertDigest(digest);
      await client.deleteManifest(repo, digest);
      this.invalidate(repo);
    },

    resolveDigest: (repo, reference) => client.headManifest(repo, reference),

    invalidate(repo) {
      lists.delete('catalog');
      if (repo) {
        lists.delete(`names:${repo}`);
        lists.delete(`enriched:${repo}`);
      }
    },
  };
}

function pickMap(obj, max) {
  if (!obj || typeof obj !== 'object') return {};
  const out = {};
  for (const [k, v] of Object.entries(obj).slice(0, max)) out[truncate(k, 120)] = truncate(v, 500);
  return out;
}

/** Hanya field yang berguna; nilai variabel lingkungan sengaja TIDAK diteruskan (sering memuat rahasia). */
function shapeConfig(cfg) {
  const c = cfg?.config || {};
  const env = Array.isArray(c.Env) ? c.Env.map((e) => String(e).split('=')[0]).slice(0, 100) : [];
  return {
    created: typeof cfg.created === 'string' ? cfg.created : null,
    author: cfg.author ? truncate(cfg.author, 200) : null,
    os: truncate(cfg.os || '', 32),
    architecture: truncate(cfg.architecture || '', 32),
    variant: cfg.variant ? truncate(cfg.variant, 32) : null,
    user: c.User ? truncate(c.User, 100) : null,
    workingDir: c.WorkingDir ? truncate(c.WorkingDir, 300) : null,
    entrypoint: Array.isArray(c.Entrypoint) ? c.Entrypoint.map((x) => truncate(x, 300)).slice(0, 30) : [],
    cmd: Array.isArray(c.Cmd) ? c.Cmd.map((x) => truncate(x, 300)).slice(0, 30) : [],
    exposedPorts: c.ExposedPorts && typeof c.ExposedPorts === 'object' ? Object.keys(c.ExposedPorts).slice(0, 50) : [],
    volumes: c.Volumes && typeof c.Volumes === 'object' ? Object.keys(c.Volumes).slice(0, 50) : [],
    envNames: env,
    labels: pickMap(c.Labels, 50),
    history: Array.isArray(cfg.history)
      ? cfg.history.slice(0, 200).map((h) => ({
          createdBy: truncate(h?.created_by || '', 400),
          emptyLayer: Boolean(h?.empty_layer),
          created: typeof h?.created === 'string' ? h.created : null,
        }))
      : [],
  };
}
