import crypto from 'node:crypto';
import { normalizeOrigin } from './config.mjs';

export const PILOT_PROTECTED_RE = /^\/?(?:fusion\/pilot-bindings|fusion\/pilot-handoffs|pilot\/)/i;
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const RELEASE_VERSION_RE = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;

export function isPilotProtectedPath(relativePath) {
  return PILOT_PROTECTED_RE.test(String(relativePath || '').replace(/^\/+/, ''));
}

export function newIdempotencyKey() {
  return crypto.randomUUID();
}

export function isUuid(value) {
  return typeof value === 'string' && UUID_RE.test(value.trim());
}

export function ensureUuid(value, label = 'id') {
  const s = String(value || '').trim();
  if (!isUuid(s)) {
    throw new CliError('VALIDATION_ERROR', `${label} 必须是合法 UUID`, { label, value });
  }
  return s;
}

function positiveId(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value);
  if (typeof value === 'string' && /^[1-9]\d{0,15}$/.test(value.trim())) return value.trim();
  return '';
}

export function isSyncedCloudMfgOrder(order) {
  if (!order || typeof order !== 'object') return false;
  const item = order.item || order;
  return Boolean(
    item.sourceProjectNumber ||
    item.sourceProjectId ||
    item.data?.sourceProjectNumber ||
    item.data?.sourceProjectId ||
    item.record?.sourceProjectNumber ||
    item.record?.sourceProjectId
  );
}

export function assertOrderWritable(order, orderId = '') {
  if (isSyncedCloudMfgOrder(order)) {
    throw new CliError(
      'SYNCED_ORDER_READ_ONLY',
      `云制造同步订单${orderId ? ` (${orderId})` : ''}受永久只读保护，禁止手工修改账款、进度或明细`,
      {
        orderId,
        sourceProjectNumber: order?.item?.sourceProjectNumber || order?.sourceProjectNumber || null,
      }
    );
  }
}

export function pilotProjectUrl(projectId, pilotOrigin = '') {
  const id = positiveId(projectId);
  const base = normalizeOrigin(pilotOrigin);
  return id && base ? `${base}/#projects/${id}` : null;
}

export function pilotDemandUrl(projectId, pilotOrigin = '') {
  const id = positiveId(projectId);
  const base = normalizeOrigin(pilotOrigin);
  return id && base ? `${base}/#demands/${id}` : null;
}

/**
 * Strict cloud-manufacturing direct-jump-link rules:
 * - submitted + positive projectId -> ONLY {pilotOrigin}/#projects/{projectId} (or projectPath if pilotOrigin unset)
 * - draft     + positive projectId -> ONLY {pilotOrigin}/#demands/{projectId}  (or demandPath if pilotOrigin unset)
 * - pending / error / missing projectId -> no link
 */
export function pilotLinksForReceipt(receipt, pilotOrigin = '') {
  if (!receipt || typeof receipt !== 'object' || receipt.error) return {};
  const id = positiveId(receipt.projectId);
  if (!id) return {};
  if (receipt.state === 'submitted') {
    const url = pilotProjectUrl(id, pilotOrigin);
    return url ? { projectUrl: url } : { projectPath: `/#projects/${id}` };
  }
  if (receipt.state === 'draft') {
    const url = pilotDemandUrl(id, pilotOrigin);
    return url ? { demandUrl: url } : { demandPath: `/#demands/${id}` };
  }
  return {};
}

export function pilotLinksForOrder(order, pilotOrigin = '') {
  const item = order?.item || order || {};
  const id = positiveId(item.sourceProjectId || item.data?.sourceProjectId);
  if (!id) return {};
  const url = pilotProjectUrl(id, pilotOrigin);
  return url ? { projectUrl: url } : { projectPath: `/#projects/${id}` };
}

export function dryRunPreview(commandName, requestSpec) {
  return {
    dryRun: true,
    executed: false,
    command: commandName,
    request: requestSpec,
  };
}

export class CliError extends Error {
  constructor(code, message, details, status = 0) {
    super(message);
    this.name = 'CliError';
    this.code = code || 'CLI_ERROR';
    this.details = details;
    this.status = status;
  }
}
