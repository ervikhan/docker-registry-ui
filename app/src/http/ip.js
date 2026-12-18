import net from 'node:net';

/**
 * Trust proxy yang aman: header X-Forwarded-* HANYA dipercaya bila peer TCP
 * langsung berada di daftar proxy tepercaya. Rantai X-Forwarded-For dibaca dari
 * kanan ke kiri; alamat pertama yang tidak tepercaya dianggap klien.
 */

const PRESETS = {
  loopback: ['127.0.0.0/8', '::1/128'],
  private: ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', 'fc00::/7'],
};

export function normalizeIp(raw) {
  if (!raw) return '';
  let ip = String(raw).trim();
  if (ip.startsWith('[') && ip.includes(']')) ip = ip.slice(1, ip.indexOf(']'));
  const zone = ip.indexOf('%');
  if (zone > 0) ip = ip.slice(0, zone);
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  if (mapped) ip = mapped[1];
  return net.isIP(ip) ? ip : '';
}

export function buildTrust(spec) {
  const list = new net.BlockList();
  let count = 0;
  for (const rawToken of String(spec ?? '').split(',')) {
    const token = rawToken.trim();
    if (!token) continue;
    const items = PRESETS[token.toLowerCase()] ?? [token];
    for (const item of items) {
      const [addr, prefix] = item.split('/');
      const type = net.isIPv6(addr) ? 'ipv6' : net.isIPv4(addr) ? 'ipv4' : null;
      if (!type) throw new Error(`TRUST_PROXY: entri tidak valid "${item}" (gunakan loopback, private, IP, atau CIDR)`);
      if (prefix === undefined) {
        list.addAddress(addr, type);
      } else {
        const p = Number(prefix);
        const max = type === 'ipv4' ? 32 : 128;
        if (!Number.isInteger(p) || p < 0 || p > max) throw new Error(`TRUST_PROXY: prefix tidak valid "${item}"`);
        list.addSubnet(addr, p, type);
      }
      count++;
    }
  }
  return {
    size: count,
    isTrusted(ip) {
      const n = normalizeIp(ip);
      if (!n) return false;
      return list.check(n, net.isIPv6(n) ? 'ipv6' : 'ipv4');
    },
  };
}

const HOST_RE = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$|^\[[0-9a-f:]+\](:\d{1,5})?$/i;

function lastOf(headerValue) {
  if (!headerValue) return '';
  const parts = String(headerValue).split(',');
  return parts[parts.length - 1].trim();
}

/**
 * Mengembalikan { ip, proto, host, fromTrustedProxy } untuk sebuah request.
 */
export function resolveClient(req, trust) {
  const peer = normalizeIp(req.socket.remoteAddress) || 'unknown';
  const base = {
    ip: peer,
    proto: req.socket.encrypted ? 'https' : 'http',
    host: String(req.headers.host || ''),
    fromTrustedProxy: false,
  };
  if (!trust.isTrusted(peer)) return base;

  let ip = peer;
  const xff = req.headers['x-forwarded-for'];
  if (xff) {
    const chain = String(xff).split(',').map((s) => normalizeIp(s));
    if (!chain.includes('')) {
      ip = chain[0];
      for (let i = chain.length - 1; i >= 0; i--) {
        if (!trust.isTrusted(chain[i])) {
          ip = chain[i];
          break;
        }
      }
    }
  }

  const protoRaw = lastOf(req.headers['x-forwarded-proto']).toLowerCase();
  const proto = protoRaw === 'https' || protoRaw === 'http' ? protoRaw : base.proto;

  const hostRaw = lastOf(req.headers['x-forwarded-host']);
  const host = hostRaw && HOST_RE.test(hostRaw) ? hostRaw : base.host;

  return { ip, proto, host, fromTrustedProxy: true };
}
