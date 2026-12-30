import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { CliError, newIdempotencyKey } from './guards.mjs';

export const SERVER_MEDIA_TYPES = Object.freeze({
  '.bmp': 'image/bmp',
  '.csv': 'text/csv',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.gif': 'image/gif',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.rtf': 'application/rtf',
  '.txt': 'text/plain',
  '.webp': 'image/webp',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.zip': 'application/zip',
});

const STREAM_THRESHOLD_BYTES = 16 * 1024 * 1024;
const COMPLETE_TIMEOUT_MS = 240_000;
const TRANSFER_TIMEOUT_MS = 300_000;

export function detectMediaType(filePath) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  return SERVER_MEDIA_TYPES[ext] || 'application/octet-stream';
}

async function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

export async function inspectLocalFile(filePath, { requireSupportedType = false, maxBytes = 500 * 1024 * 1024 } = {}) {
  const resolved = path.resolve(filePath);
  const stat = await fsp.stat(resolved).catch(() => {
    throw new CliError('FILE_NOT_FOUND', `本地文件不存在: ${resolved}`);
  });
  if (!stat.isFile()) throw new CliError('VALIDATION_ERROR', `路径不是普通文件: ${resolved}`);
  if (stat.size <= 0) throw new CliError('VALIDATION_ERROR', `不能上传空文件: ${resolved}`);
  if (stat.size > maxBytes) throw new CliError('FILE_TOO_LARGE', `文件超出大小上限 (${maxBytes} bytes): ${resolved}`);
  const name = path.basename(resolved);
  const mediaType = detectMediaType(name);
  if (requireSupportedType && mediaType === 'application/octet-stream') {
    throw new CliError('UNSUPPORTED_FILE_TYPE', `不支持的文件扩展名: ${path.extname(name)}`, {
      allowed: Object.keys(SERVER_MEDIA_TYPES),
    });
  }
  const sha256 = await sha256File(resolved);
  return { path: resolved, name, sizeBytes: stat.size, sha256, mediaType };
}

export async function readLocalFileMeta(filePath, options = {}) {
  const meta = await inspectLocalFile(filePath, options);
  const buffer = await fsp.readFile(meta.path);
  return { ...meta, buffer };
}

export async function writeOutputFile(outPath, buffer) {
  const resolved = path.resolve(outPath);
  await fsp.mkdir(path.dirname(resolved), { recursive: true });
  await fsp.writeFile(resolved, buffer);
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  return { path: resolved, sizeBytes: buffer.byteLength, sha256 };
}

/**
 * Matches src/lib/followupApi.ts resolveSignedTransferUrl:
 * Local file-gateway signed URLs (/local-files/* and /api/v1/local-files/*)
 * are rewritten onto the active origin so LAN / custom --origin never leaks to WAN.
 */
export function resolveSignedUrl(signedUrl, origin) {
  if (!signedUrl || typeof signedUrl !== 'string') {
    throw new CliError('INVALID_UPLOAD_URL', '服务器未返回有效的文件签名地址');
  }
  const parsed = new URL(signedUrl, origin);
  if (/^\/(?:api\/v1\/)?local-files\//i.test(parsed.pathname)) {
    return new URL(`${parsed.pathname}${parsed.search}`, origin).toString();
  }
  return parsed.toString();
}

export async function uploadCustomerAttachment(client, customerId, filePath) {
  const file = await inspectLocalFile(filePath, { requireSupportedType: true });
  const origin = await client.ensureOrigin();
  const regKey = `cli-upload-${newIdempotencyKey()}`;
  const registered = await client.request('files/upload-requests', {
    method: 'POST',
    headers: { 'Idempotency-Key': regKey },
    body: {
      files: [{
        name: file.name,
        mediaType: file.mediaType,
        sizeBytes: file.sizeBytes,
        sha256: file.sha256,
      }],
    },
  });
  const entry = registered?.uploads?.[0];
  const fileId = entry?.file?.id || entry?.fileId;
  if (!fileId) throw new CliError('UPLOAD_REGISTER_FAILED', '服务器未返回 fileId');

  if (entry.uploadRequired) {
    const uploadUrl = resolveSignedUrl(entry.uploadUrl, origin);
    const useStream = file.sizeBytes > STREAM_THRESHOLD_BYTES;
    const body = useStream
      ? Readable.toWeb(fs.createReadStream(file.path))
      : await fsp.readFile(file.path);
    const putRes = await client.fetchImpl(uploadUrl, {
      method: 'PUT',
      redirect: 'error',
      ...(useStream ? { duplex: 'half' } : {}),
      headers: {
        'Content-Type': file.mediaType,
        'Content-Length': String(file.sizeBytes),
        'x-oss-meta-sha256': file.sha256,
        'x-oss-forbid-overwrite': 'true',
      },
      body,
      signal: AbortSignal.timeout(Math.max(client.config.timeoutMs, TRANSFER_TIMEOUT_MS)),
    });
    if (!putRes.ok && putRes.status !== 409 && putRes.status !== 412) {
      throw new CliError('UPLOAD_TRANSFER_FAILED', `文件对象上传失败 (${putRes.status})`, { fileId });
    }
  }

  const completed = await client.request(`files/${encodeURIComponent(fileId)}/complete`, {
    method: 'POST',
    headers: { 'Idempotency-Key': `file-complete:${fileId}:${file.sha256}` },
    body: {},
    timeoutMs: Math.max(client.config.timeoutMs, COMPLETE_TIMEOUT_MS),
  });
  const ready = completed?.file || completed;
  if (ready?.sha256 && ready.sha256 !== file.sha256) {
    throw new CliError('CHECKSUM_MISMATCH', '上传后文件 SHA-256 校验不一致', { fileId });
  }
  const linked = await client.request('files/customer-attachments/upload-workflow', {
    method: 'POST',
    headers: { 'Idempotency-Key': `customer-file:${customerId}:${fileId}:attachment` },
    body: { customerId, fileId },
  });
  return { file: ready, linked };
}

export async function downloadCustomerAttachment(client, fileId, outPath) {
  const origin = await client.ensureOrigin();
  const signed = await client.request(`files/${encodeURIComponent(fileId)}/download`, {
    method: 'GET',
    coalesce: false,
  });
  const rawUrl = signed?.downloadUrl || signed?.url;
  if (!rawUrl) throw new CliError('DOWNLOAD_URL_MISSING', '服务器未返回下载地址', signed);
  const url = resolveSignedUrl(rawUrl, origin);
  const res = await client.fetchImpl(url, {
    method: 'GET',
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(Math.max(client.config.timeoutMs, TRANSFER_TIMEOUT_MS)),
  });
  if (!res.ok) throw new CliError('DOWNLOAD_FAILED', `附件下载失败 (${res.status})`, { fileId });
  const buf = Buffer.from(await res.arrayBuffer());
  const expectedSha256 = signed?.file?.sha256 || signed?.sha256 || '';
  const actualSha = crypto.createHash('sha256').update(buf).digest('hex');
  if (expectedSha256 && actualSha !== String(expectedSha256).toLowerCase()) {
    throw new CliError('CHECKSUM_MISMATCH', '下载附件 SHA-256 校验不一致', { fileId, expectedSha256, actualSha });
  }
  const saved = await writeOutputFile(outPath, buf);
  return { fileId, ...saved, mediaType: res.headers.get('content-type') || 'application/octet-stream' };
}

export async function downloadDirect(client, relativePath, outPath, { expectedSha256, timeoutMs = 120_000 } = {}) {
  const res = await client.request(relativePath, {
    method: 'GET',
    rawResponse: true,
    coalesce: false,
    timeoutMs: Math.max(client.config.timeoutMs, timeoutMs),
  });
  const buf = Buffer.from(await res.arrayBuffer());
  const actualSha = crypto.createHash('sha256').update(buf).digest('hex');
  if (expectedSha256 && actualSha !== expectedSha256.toLowerCase()) {
    throw new CliError('CHECKSUM_MISMATCH', '下载文件 SHA-256 校验不一致', { expectedSha256, actualSha });
  }
  const saved = await writeOutputFile(outPath, buf);
  return { ...saved, contentType: res.headers.get('content-type') || 'application/octet-stream' };
}
