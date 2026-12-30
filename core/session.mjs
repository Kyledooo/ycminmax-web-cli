import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { normalizeOrigin } from './config.mjs';
import { CliError } from './guards.mjs';

function cookieExpired(entry, now = Date.now()) {
  return typeof entry.expiresAt === 'number' && entry.expiresAt <= now;
}

export function parseSetCookie(headerLine, requestPath = '/') {
  if (!headerLine || typeof headerLine !== 'string') return null;
  const segments = headerLine.split(';').map((s) => s.trim()).filter(Boolean);
  if (!segments.length) return null;
  const pair = segments.shift();
  const eq = pair.indexOf('=');
  if (eq <= 0) return null;
  const name = pair.slice(0, eq).trim();
  const value = pair.slice(eq + 1);
  if (!/^[\w.-]+$/.test(name)) return null;

  let cookiePath = '';
  let expiresAt = null;
  let maxAge = null;
  let httpOnly = false;
  let secure = false;
  let sameSite = '';

  for (const attr of segments) {
    const idx = attr.indexOf('=');
    const key = (idx === -1 ? attr : attr.slice(0, idx)).trim().toLowerCase();
    const val = idx === -1 ? '' : attr.slice(idx + 1).trim();
    if (key === 'path' && val.startsWith('/')) cookiePath = val;
    else if (key === 'max-age' && /^-?\d+$/.test(val)) maxAge = Number(val);
    else if (key === 'expires') {
      const ts = Date.parse(val);
      if (Number.isFinite(ts)) expiresAt = ts;
    } else if (key === 'httponly') httpOnly = true;
    else if (key === 'secure') secure = true;
    else if (key === 'samesite') sameSite = val;
  }

  if (!cookiePath) {
    const lastSlash = requestPath.lastIndexOf('/');
    cookiePath = lastSlash > 0 ? requestPath.slice(0, lastSlash) : '/';
  }
  if (maxAge !== null) {
    expiresAt = maxAge <= 0 ? 0 : Date.now() + maxAge * 1000;
  }

  return { name, value, path: cookiePath, expiresAt, httpOnly, secure, sameSite };
}

function pathMatches(requestPath, cookiePath) {
  if (!cookiePath || cookiePath === '/') return true;
  if (requestPath === cookiePath) return true;
  if (!requestPath.startsWith(cookiePath)) return false;
  return cookiePath.endsWith('/') || requestPath[cookiePath.length] === '/';
}

export function getSetCookies(response) {
  if (typeof response.headers?.getSetCookie === 'function') {
    return response.headers.getSetCookie();
  }
  const raw = response.headers?.get?.('set-cookie');
  return raw ? [raw] : [];
}

async function atomicRename(tmp, target) {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      await fs.rename(tmp, target);
      return;
    } catch (err) {
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(err?.code) || attempt === 3) throw err;
      await new Promise((r) => setTimeout(r, 25 * (attempt + 1)));
    }
  }
}

export class SessionStore {
  constructor(sessionFile) {
    this.sessionFile = path.resolve(sessionFile);
    this.state = {
      version: 1,
      activeOrigin: '',
      clientVersion: '',
      user: null,
      deviceId: '',
      origins: {},
    };
    this.loaded = false;
  }

  async load() {
    if (this.loaded) return this.state;
    try {
      const raw = await fs.readFile(this.sessionFile, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && parsed.origins && typeof parsed.origins === 'object') {
        this.state = {
          version: 1,
          activeOrigin: typeof parsed.activeOrigin === 'string' ? parsed.activeOrigin : '',
          clientVersion: typeof parsed.clientVersion === 'string' ? parsed.clientVersion : '',
          user: parsed.user || null,
          deviceId: typeof parsed.deviceId === 'string' ? parsed.deviceId : '',
          origins: parsed.origins,
        };
      }
    } catch (err) {
      if (err?.code !== 'ENOENT') {
        throw new Error(`无法读取本地会话文件 ${this.sessionFile}: ${err.message}`);
      }
    }
    this.loaded = true;
    return this.state;
  }

  async save() {
    const dir = path.dirname(this.sessionFile);
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const tmp = `${this.sessionFile}.${process.pid}.${crypto.randomUUID()}.tmp`;
    const content = JSON.stringify(this.state, null, 2);
    try {
      await fs.writeFile(tmp, content, { encoding: 'utf8', mode: 0o600 });
      try { await fs.chmod(tmp, 0o600); } catch {}
      await atomicRename(tmp, this.sessionFile);
      try { await fs.chmod(this.sessionFile, 0o600); } catch {}
    } catch (err) {
      await fs.rm(tmp, { force: true }).catch(() => {});
      throw err;
    }
  }

  async clear(origin) {
    await this.load();
    if (origin) {
      const key = normalizeOrigin(origin);
      delete this.state.origins[key];
      if (this.state.activeOrigin === key) {
        this.state.activeOrigin = '';
        this.state.user = null;
        this.state.deviceId = '';
      }
    } else {
      this.state = { version: 1, activeOrigin: '', clientVersion: this.state.clientVersion || '', user: null, deviceId: '', origins: {} };
    }
    await this.save();
  }

  getCookies(origin) {
    const key = normalizeOrigin(origin);
    const list = Array.isArray(this.state.origins[key]?.cookies) ? this.state.origins[key].cookies : [];
    const now = Date.now();
    return list.filter((c) => c && c.name && !cookieExpired(c, now));
  }

  setCookiesFromResponse(origin, requestPath, response) {
    const lines = getSetCookies(response);
    if (!lines.length) return false;
    const key = normalizeOrigin(origin);
    if (!this.state.origins[key]) {
      this.state.origins[key] = { cookies: [], updatedAt: new Date().toISOString() };
    }
    const existing = this.getCookies(key);
    const map = new Map(existing.map((c) => [`${c.name}\0${c.path}`, c]));
    for (const line of lines) {
      const parsed = parseSetCookie(line, requestPath);
      if (!parsed) continue;
      const id = `${parsed.name}\0${parsed.path}`;
      if (cookieExpired(parsed) || parsed.value === '') {
        map.delete(id);
      } else {
        map.set(id, parsed);
      }
    }
    this.state.origins[key].cookies = [...map.values()];
    this.state.origins[key].updatedAt = new Date().toISOString();
    return true;
  }

  cookieHeader(origin, requestPath) {
    const matched = this.getCookies(origin).filter((c) => pathMatches(requestPath, c.path));
    matched.sort((a, b) => (b.path || '/').length - (a.path || '/').length);
    const deduped = new Map();
    for (const c of matched) {
      if (!deduped.has(c.name)) deduped.set(c.name, c);
    }
    return [...deduped.values()].map((c) => `${c.name}=${c.value}`).join('; ');
  }

  csrfToken(origin) {
    const cookies = this.getCookies(origin).filter((c) => c.name === 'yc_csrf');
    cookies.sort((a, b) => (b.path || '/').length - (a.path || '/').length);
    const cookie = cookies[0];
    if (!cookie) return '';
    try { return decodeURIComponent(cookie.value); }
    catch { return cookie.value; }
  }

  hasSession(origin) {
    if (!origin) return false;
    const cookies = this.getCookies(origin);
    return cookies.some((c) => c.name === 'yc_at' || c.name === 'yc_rt');
  }

  setIdentity(origin, { user, deviceId, clientVersion } = {}) {
    const key = normalizeOrigin(origin);
    this.state.activeOrigin = key;
    if (user !== undefined) this.state.user = user;
    if (deviceId !== undefined) this.state.deviceId = deviceId || '';
    if (clientVersion) this.state.clientVersion = clientVersion;
  }
}

export async function probeHealth(origin, timeoutMs, fetchImpl = fetch) {
  if (!origin) return { ok: false, origin: '', error: 'NOT_CONFIGURED' };
  try {
    const res = await fetchImpl(`${normalizeOrigin(origin)}/health/live`, {
      method: 'GET',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status !== 200) return { ok: false, origin, status: res.status };
    const data = await res.json().catch(() => null);
    const healthy = data?.service === 'api' && data?.status === 'ok';
    return { ok: healthy, origin, status: res.status, data };
  } catch (err) {
    return { ok: false, origin, error: err?.message || 'UNREACHABLE' };
  }
}

export async function selectOrigin(config, store, fetchImpl = fetch) {
  await store.load();
  if (config.explicitOrigin) return config.explicitOrigin;

  const saved = store.state.activeOrigin;
  const lan = config.lanOrigin ? await probeHealth(config.lanOrigin, config.lanTimeoutMs, fetchImpl) : null;
  if (lan?.ok && (store.hasSession(config.lanOrigin) || !saved || !store.hasSession(saved))) {
    return config.lanOrigin;
  }
  if (saved && store.hasSession(saved)) {
    const checkSaved = saved === config.lanOrigin && lan ? lan : await probeHealth(saved, config.timeoutMs, fetchImpl);
    if (checkSaved.ok) return saved;
  }
  if (lan?.ok) return config.lanOrigin;
  if (config.wanOrigin) {
    const wan = await probeHealth(config.wanOrigin, config.timeoutMs, fetchImpl);
    if (wan.ok) return config.wanOrigin;
    return saved || config.wanOrigin;
  }
  if (saved) return saved;
  if (config.lanOrigin) return config.lanOrigin;

  throw new CliError(
    'CONFIG_REQUIRED',
    '尚未配置服务地址，请先运行: yc config set --wan <https://正式服务地址> [--lan <https://内网地址>] [--pilot <https://云制造地址>]'
  );
}
