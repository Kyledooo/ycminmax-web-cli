import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_CLIENT_VERSION = '3.0.5';
export const DEFAULT_LAN_TIMEOUT_MS = 1200;
export const DEFAULT_TIMEOUT_MS = 20000;

export function normalizeOrigin(value) {
  const raw = String(value || '').trim().replace(/\/+$/, '');
  if (!raw) return '';
  const url = new URL(raw);
  if (!['https:', 'http:'].includes(url.protocol)) {
    throw new Error(`无效的服务地址协议: ${url.protocol}`);
  }
  return url.origin;
}

export function defaultDataDir() {
  if (process.platform === 'win32') {
    const base = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(base, 'yc-cli');
  }
  const base = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(base, 'yc-cli');
}

export function defaultSessionFile() {
  if (process.env.YC_CLI_SESSION_FILE) {
    return path.resolve(process.env.YC_CLI_SESSION_FILE);
  }
  return path.join(defaultDataDir(), 'session.json');
}

export function defaultConfigFile() {
  if (process.env.YC_CLI_CONFIG_FILE) {
    return path.resolve(process.env.YC_CLI_CONFIG_FILE);
  }
  return path.join(defaultDataDir(), 'config.json');
}

export function readSavedConfigSync(configFile) {
  try {
    const raw = fs.readFileSync(path.resolve(configFile), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export async function writeSavedConfig(configFile, next) {
  const resolved = path.resolve(configFile);
  await fsp.mkdir(path.dirname(resolved), { recursive: true, mode: 0o700 });
  const payload = {
    version: 1,
    wanOrigin: next.wanOrigin ? normalizeOrigin(next.wanOrigin) : '',
    lanOrigin: next.lanOrigin ? normalizeOrigin(next.lanOrigin) : '',
    pilotOrigin: next.pilotOrigin ? normalizeOrigin(next.pilotOrigin) : '',
    updatedAt: new Date().toISOString(),
  };
  await fsp.writeFile(resolved, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  try { await fsp.chmod(resolved, 0o600); } catch {}
  return payload;
}

export async function clearSavedConfig(configFile) {
  await fsp.rm(path.resolve(configFile), { force: true });
}

export function resolveConfig(overrides = {}) {
  const configFile = path.resolve(overrides.configFile || defaultConfigFile());
  const saved = overrides.ignoreSavedConfig ? {} : readSavedConfigSync(configFile);

  const explicitOrigin = normalizeOrigin(overrides.origin || process.env.YC_CLI_ORIGIN || '');
  const lanOrigin = normalizeOrigin(
    overrides.lanOrigin !== undefined
      ? overrides.lanOrigin
      : (process.env.YC_CLI_LAN_ORIGIN || saved.lanOrigin || '')
  );
  const wanOrigin = normalizeOrigin(
    overrides.wanOrigin !== undefined
      ? overrides.wanOrigin
      : (process.env.YC_CLI_WAN_ORIGIN || saved.wanOrigin || '')
  );
  const pilotOrigin = normalizeOrigin(
    overrides.pilotOrigin !== undefined
      ? overrides.pilotOrigin
      : (process.env.YC_CLI_PILOT_ORIGIN || saved.pilotOrigin || '')
  );

  const origins = explicitOrigin
    ? [explicitOrigin]
    : [...new Set([lanOrigin, wanOrigin].filter(Boolean))];

  return {
    configFile,
    explicitOrigin,
    lanOrigin,
    wanOrigin,
    pilotOrigin,
    origins,
    sessionFile: path.resolve(overrides.sessionFile || defaultSessionFile()),
    clientVersion: String(overrides.clientVersion || process.env.YC_CLI_CLIENT_VERSION || DEFAULT_CLIENT_VERSION),
    lanTimeoutMs: Number(overrides.lanTimeoutMs || process.env.YC_CLI_LAN_TIMEOUT_MS || DEFAULT_LAN_TIMEOUT_MS),
    timeoutMs: Number(overrides.timeoutMs || process.env.YC_CLI_TIMEOUT_MS || DEFAULT_TIMEOUT_MS),
  };
}
