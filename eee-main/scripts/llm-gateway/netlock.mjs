// Network lock — importing this module stops the current Node process from
// connecting anywhere except this computer (127.0.0.1 / localhost / ::1).
// Covers fetch, http/https and every net/tls socket. Import it FIRST.
//
// Used by the document review (company files must never leave the machine)
// and by every self-test (tests must never reach Supabase or the internet).

import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

export const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function refuse(host) {
  throw new Error(`network lock: connection to "${host}" refused (documents must stay on this machine)`);
}

if (!globalThis.__erpNetLock) {
  globalThis.__erpNetLock = true;

  const hostOf = (target) => {
    if (typeof target === 'string' || target instanceof URL) return new URL(String(target)).hostname;
    return target?.hostname ?? target?.host ?? 'localhost';
  };

  const realFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const host = new URL(typeof input === 'string' || input instanceof URL ? String(input) : input.url).hostname;
    if (!LOCAL_HOSTS.has(host)) refuse(host);
    return realFetch(input, init);
  };

  for (const mod of [http, https]) {
    for (const fn of ['request', 'get']) {
      const orig = mod[fn];
      mod[fn] = function (target, ...rest) {
        const host = String(hostOf(target)).split(':')[0];
        if (!LOCAL_HOSTS.has(host)) refuse(host);
        return orig.call(this, target, ...rest);
      };
    }
  }

  const realConnect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (...args) {
    const o = Array.isArray(args[0]) ? args[0][0] : args[0]; // net.connect() passes normalized [options, cb]
    if (typeof o === 'object' && o?.path) return realConnect.apply(this, args); // local pipe
    const host = typeof o === 'object' && o !== null ? (o.host ?? 'localhost') : (typeof args[1] === 'string' ? args[1] : 'localhost');
    if (!LOCAL_HOSTS.has(host)) refuse(host);
    return realConnect.apply(this, args);
  };
}
