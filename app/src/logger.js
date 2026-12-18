const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

/** Logger JSON satu-baris ke stdout (cocok untuk `docker logs`). Tidak pernah mencatat rahasia. */
export function createLogger(level = 'info', out = process.stdout) {
  const min = LEVELS[level] ?? LEVELS.info;
  function write(lvl, msg, fields) {
    if (LEVELS[lvl] < min) return;
    const line = JSON.stringify({ ts: new Date().toISOString(), level: lvl, msg, ...fields });
    out.write(`${line}\n`);
  }
  return {
    debug: (m, f) => write('debug', m, f),
    info: (m, f) => write('info', m, f),
    warn: (m, f) => write('warn', m, f),
    error: (m, f) => write('error', m, f),
  };
}
