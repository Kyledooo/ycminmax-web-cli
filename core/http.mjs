import crypto from 'node:crypto';
import { CliError, RELEASE_VERSION_RE, isPilotProtectedPath } from './guards.mjs';
import { selectOrigin } from './session.mjs';

const API_PREFIX = '/api/v1/';
const NO_REFRESH_PATHS = new Set(['web-auth/login', 'web-auth/refresh', 'web-auth/logout']);

async function parseBodySafe(response) {
  const text = await response.text();
  if (!text) return null;
  try { return JSON.parse(text); }
  catch { return { raw: text }; }
}

export class YcHttpClient {
  constructor({ config, store, fetchImpl = fetch }) {
    this.config = config;
    this.store = store;
    this.fetchImpl = fetchImpl;
    this.activeOrigin = '';
    this.activeClientVersion = config.clientVersion;
    this.inFlightRefresh = null;
    this.inFlightReads = new Map();
  }

  async ensureOrigin() {
    await this.store.load();
    if (this.store.state.clientVersion && RELEASE_VERSION_RE.test(this.store.state.clientVersion)) {
      this.activeClientVersion = this.store.state.clientVersion;
    }
    if (!this.activeOrigin) {
      this.activeOrigin = await selectOrigin(this.config, this.store, this.fetchImpl);
    }
    return this.activeOrigin;
  }

  setOrigin(origin) {
    this.activeOrigin = origin;
  }

  async refreshSession() {
    if (this.inFlightRefresh) return this.inFlightRefresh;
    this.inFlightRefresh = (async () => {
      const origin = await this.ensureOrigin();
      const requestPath = `${API_PREFIX}web-auth/refresh`;
      const headers = new Headers({
        'Content-Type': 'application/json',
        'X-Client-Version': this.activeClientVersion,
        Origin: origin,
        Referer: `${origin}/`,
      });
      const cookieHeader = this.store.cookieHeader(origin, requestPath);
      if (cookieHeader) headers.set('Cookie', cookieHeader);
      const csrf = this.store.csrfToken(origin);
      if (csrf) headers.set('X-YC-CSRF', csrf);

      const res = await this.fetchImpl(`${origin}${requestPath}`, {
        method: 'POST',
        redirect: 'error',
        cache: 'no-store',
        headers,
        body: JSON.stringify({ refreshRequestId: crypto.randomUUID() }),
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
      this.store.setCookiesFromResponse(origin, requestPath, res);
      const data = await parseBodySafe(res);
      if (!res.ok) {
        await this.store.save().catch(() => {});
        throw new CliError(
          data?.code || 'UNAUTHORIZED',
          data?.message || `当前入口 ${origin} 登录状态已失效，请重新执行 yc auth login`,
          data?.details,
          res.status
        );
      }
      this.store.setIdentity(origin, {
        user: data?.user,
        deviceId: data?.deviceId,
        clientVersion: this.activeClientVersion,
      });
      await this.store.save();
      return data;
    })().finally(() => {
      this.inFlightRefresh = null;
    });
    return this.inFlightRefresh;
  }

  /**
   * Core HTTP request matching webApi.js invariants:
   * - Sends Cookie jar, Origin, X-YC-CSRF (mutating), X-Client-Version.
   * - Allows single 401 refresh on normal endpoints AND web-auth/session.
   * - RED LINE (AGENTS.md): pilot-bindings, pilot-handoffs, and pilot/*
   *   NEVER coalesce GET requests, NEVER auto-retry transient errors,
   *   and NEVER auto-refresh/replay requests.
   */
  async request(relativePath, options = {}) {
    const cleanPath = String(relativePath || '').replace(/^\/+/, '');
    const method = String(options.method || 'GET').toUpperCase();
    const isMutating = !['GET', 'HEAD', 'OPTIONS'].includes(method);
    const pilotProtected = isPilotProtectedPath(cleanPath);
    const origin = options.origin || await this.ensureOrigin();
    const requestPath = `${API_PREFIX}${cleanPath}`;
    const pathnameOnly = requestPath.split('?')[0];
    const barePath = cleanPath.split('?')[0];

    const execute = async (allowRefresh, allowVersionBump) => {
      const headers = new Headers(options.headers || {});
      if (!headers.has('X-Client-Version')) headers.set('X-Client-Version', this.activeClientVersion);
      if (!headers.has('Origin')) headers.set('Origin', origin);
      if (!headers.has('Referer')) headers.set('Referer', `${origin}/`);
      const cookieHeader = this.store.cookieHeader(origin, pathnameOnly);
      if (cookieHeader && !headers.has('Cookie')) headers.set('Cookie', cookieHeader);
      if (isMutating && barePath !== 'web-auth/login') {
        const csrf = this.store.csrfToken(origin);
        if (csrf && !headers.has('X-YC-CSRF')) headers.set('X-YC-CSRF', csrf);
      }

      let body = options.body;
      if (
        body !== undefined &&
        body !== null &&
        !(body instanceof Buffer) &&
        !(body instanceof Uint8Array) &&
        !(body instanceof FormData) &&
        typeof body !== 'string'
      ) {
        if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
        body = JSON.stringify(body);
      }

      const res = await this.fetchImpl(`${origin}${requestPath}`, {
        method,
        redirect: options.redirect || 'error',
        cache: 'no-store',
        headers,
        body,
        signal: options.signal || AbortSignal.timeout(options.timeoutMs || this.config.timeoutMs),
      });

      const changedCookies = this.store.setCookiesFromResponse(origin, pathnameOnly, res);
      if (changedCookies) await this.store.save();

      if (res.status === 401 && allowRefresh && !NO_REFRESH_PATHS.has(barePath)) {
        await this.refreshSession();
        return execute(false, allowVersionBump);
      }

      if (options.rawResponse) {
        if (!res.ok) {
          const data = await parseBodySafe(res);
          throw new CliError(
            data?.code || data?.error?.code || 'HTTP_ERROR',
            data?.message || data?.error?.message || `请求失败 (${res.status})`,
            data?.details || data?.error?.details,
            res.status
          );
        }
        return res;
      }

      const data = await parseBodySafe(res);
      if (res.status === 426 && !pilotProtected) {
        const minVer = String(data?.details?.minimumClientVersion || data?.error?.details?.minimumClientVersion || '').trim();
        if (RELEASE_VERSION_RE.test(minVer) && minVer !== this.activeClientVersion && allowVersionBump) {
          this.activeClientVersion = minVer;
          this.store.setIdentity(origin, { clientVersion: minVer });
          await this.store.save();
          return execute(allowRefresh, false);
        }
      }

      if (!res.ok) {
        const fallbackMsg = res.status === 401 && !this.store.hasSession(origin)
          ? `当前入口 ${origin} 未登录，请先执行 yc auth login`
          : `请求失败 (${res.status})`;
        throw new CliError(
          data?.code || data?.error?.code || (res.status === 401 ? 'UNAUTHORIZED' : 'HTTP_ERROR'),
          data?.message || data?.error?.message || fallbackMsg,
          data?.details || data?.error?.details,
          res.status
        );
      }
      return data;
    };

    if (method === 'GET' && !pilotProtected && options.coalesce !== false && !options.rawResponse) {
      const key = `${origin}|${cleanPath}`;
      if (this.inFlightReads.has(key)) return this.inFlightReads.get(key);
      const pending = execute(true, true).finally(() => this.inFlightReads.delete(key));
      this.inFlightReads.set(key, pending);
      return pending;
    }

    return execute(!pilotProtected && !options.noRefresh, !pilotProtected);
  }
}
