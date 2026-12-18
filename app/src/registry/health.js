/**
 * Pemantau kesehatan Registry di latar belakang. Hasil di-cache sehingga
 * dashboard (banyak pengguna) tidak membebani registry.
 */
export function createHealthMonitor({ client, intervalMs, logger }) {
  let state = {
    status: 'unknown', // online | auth_failed | degraded | offline | unknown
    latencyMs: null,
    apiVersion: null,
    deleteEnabled: null,
    checkedAt: null,
    message: 'Belum diperiksa',
  };
  let timer = null;
  let lastDeleteProbe = 0;
  let running = false;

  async function check() {
    if (running) return state;
    running = true;
    try {
      const r = await client.ping();
      let status;
      let message;
      if (r.status === 200) {
        status = 'online';
        message = 'Registry merespons normal';
      } else if (r.status === 401) {
        status = 'auth_failed';
        message = 'Registry meminta autentikasi; kredensial layanan UI belum diatur';
      } else {
        status = 'degraded';
        message = `Registry membalas HTTP ${r.status}`;
      }
      let deleteEnabled = state.deleteEnabled;
      if (status === 'online' && Date.now() - lastDeleteProbe > 5 * 60_000) {
        deleteEnabled = await client.probeDeleteEnabled();
        lastDeleteProbe = Date.now();
      }
      state = { status, latencyMs: r.latencyMs, apiVersion: r.apiVersion, deleteEnabled, checkedAt: new Date().toISOString(), message };
    } catch (err) {
      const message = err?.message || 'Registry tidak dapat dihubungi';
      if (state.status !== 'offline') logger?.warn('registry health: offline', { reason: err?.code || message });
      state = { ...state, status: err?.code === 'REGISTRY_AUTH_FAILED' ? 'auth_failed' : 'offline', latencyMs: null, checkedAt: new Date().toISOString(), message };
    } finally {
      running = false;
    }
    return state;
  }

  return {
    get state() {
      return state;
    },
    check,
    start() {
      check();
      timer = setInterval(check, intervalMs);
      timer.unref();
    },
    stop() {
      clearInterval(timer);
    },
  };
}
