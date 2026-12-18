import { loadConfig } from './config.js';
import { createLogger } from './logger.js';
import { createApp } from './app.js';

let logger = createLogger('info');

async function main() {
  const config = loadConfig();
  logger = createLogger(config.logLevel);
  const app = createApp({ config, logger });
  const addr = await app.start();
  logger.info('registry-ui started', {
    listen: `${addr.address}:${addr.port}`,
    registry: config.registryUrl.origin,
    publicUrl: config.publicUrl?.origin ?? null,
    requireHttps: config.requireHttps,
    users: app.users.size,
    node: process.version,
  });

  let stopping = false;
  const shutdown = async (signal) => {
    if (stopping) return;
    stopping = true;
    logger.info('shutting down', { signal });
    const force = setTimeout(() => process.exit(1), 10_000);
    force.unref();
    await app.stop();
    process.exit(0);
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

process.on('unhandledRejection', (reason) => {
  logger.error('unhandledRejection', { reason: String(reason?.stack || reason) });
});

main().catch((err) => {
  // Pesan konfigurasi tidak memuat nilai rahasia
  logger.error('startup failed', { error: err.message });
  process.exit(1);
});
