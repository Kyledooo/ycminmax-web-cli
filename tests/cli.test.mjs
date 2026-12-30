import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { resolveConfig } from '../core/config.mjs';
import { SessionStore } from '../core/session.mjs';
import { YcHttpClient } from '../core/http.mjs';
import { resolveSignedUrl } from '../core/files.mjs';
import { REGISTRY, mcpToolName, runCommand } from '../core/registry.mjs';
import { buildMcpTools, startMcpStdioServer } from '../core/mcp.mjs';

const execFileAsync = promisify(execFile);
const CLI_BIN = path.resolve(import.meta.dirname, '..', 'bin', 'yc.mjs');

async function makeTempDir() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'yc-cli-test-'));
}

async function startMockServer(handler) {
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    await handler(req, res, body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    origin: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); }),
  };
}

function sendJson(res, status, data, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
  res.end(JSON.stringify(data));
}

test('Unconfigured client returns CONFIG_REQUIRED; config.set/show/clear persist endpoints locally', async (t) => {
  const dir = await makeTempDir();
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const configFile = path.join(dir, 'config.json');
  const sessionFile = path.join(dir, 'session.json');
  const emptyConfig = resolveConfig({ configFile, sessionFile, lanOrigin: '', wanOrigin: '', pilotOrigin: '' });
  const client = new YcHttpClient({ config: emptyConfig, store: new SessionStore(sessionFile) });

  const health = await runCommand('system.health', {}, { client });
  assert.equal(health.configured, false);
  assert.equal(health.selectedOrigin, null);
  await assert.rejects(() => runCommand('auth.whoami', {}, { client }), { code: 'CONFIG_REQUIRED' });

  const saved = await runCommand(
    'config.set',
    { wan: 'https://wan.example.invalid:8443/', lan: 'https://lan.example.invalid:8443', pilot: 'https://pilot.example.invalid' },
    { client }
  );
  assert.equal(saved.wanOrigin, 'https://wan.example.invalid:8443');
  assert.equal(saved.lanOrigin, 'https://lan.example.invalid:8443');
  assert.equal(saved.pilotOrigin, 'https://pilot.example.invalid');

  const reloaded = resolveConfig({ configFile, sessionFile });
  assert.equal(reloaded.wanOrigin, 'https://wan.example.invalid:8443');
  assert.equal(reloaded.lanOrigin, 'https://lan.example.invalid:8443');
  assert.equal(reloaded.pilotOrigin, 'https://pilot.example.invalid');

  const shown = await runCommand('config.show', {}, { client: new YcHttpClient({ config: reloaded, store: new SessionStore(sessionFile) }) });
  assert.equal(shown.effective.wanOrigin, 'https://wan.example.invalid:8443');

  await runCommand('config.clear', {}, { client });
  const afterClear = resolveConfig({ configFile, sessionFile, ignoreSavedConfig: false });
  assert.equal(afterClear.wanOrigin, '');
});

test('LAN-first auto-fallback selects WAN when LAN is unreachable', async (t) => {
  const dir = await makeTempDir();
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const wan = await startMockServer((req, res) => {
    if (req.url === '/health/live') return sendJson(res, 200, { service: 'api', status: 'ok' });
    sendJson(res, 404, { code: 'NOT_FOUND' });
  });
  t.after(() => wan.close());

  const config = resolveConfig({
    configFile: path.join(dir, 'config.json'),
    lanOrigin: 'http://127.0.0.1:1',
    wanOrigin: wan.origin,
    lanTimeoutMs: 250,
    sessionFile: path.join(dir, 'session.json'),
  });
  const store = new SessionStore(config.sessionFile);
  const client = new YcHttpClient({ config, store });
  const result = await runCommand('system.health', {}, { client });
  assert.equal(result.configured, true);
  assert.equal(result.selectedOrigin, wan.origin);
  assert.equal(result.lan.ok, false);
  assert.equal(result.wan.ok, true);
});

test('Cookie dedup, CSRF, 426 bump, auth.whoami 401 refresh, and change-password immediate refresh', async (t) => {
  const dir = await makeTempDir();
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  let refreshCount = 0;
  let tokenVersion = 1;
  const server = await startMockServer((req, res) => {
    const url = req.url;
    const cookie = String(req.headers.cookie || '');
    const csrfPairs = cookie.split(';').map((s) => s.trim()).filter((x) => x.startsWith('yc_csrf='));
    assert.ok(csrfPairs.length <= 1, `duplicate yc_csrf cookies sent: ${cookie}`);

    if (url === '/health/live') return sendJson(res, 200, { service: 'api', status: 'ok' });
    if (url === '/api/v1/web-auth/login') {
      assert.equal(req.headers.origin, server.origin);
      return sendJson(
        res,
        200,
        { user: { id: 'u-1', role: 'super_admin', loginName: 'demo-admin' }, deviceId: 'dev-1' },
        {
          'Set-Cookie': [
            'yc_at=at-v1; Path=/api/v1; HttpOnly',
            'yc_csrf=csrf-token-123; Path=/',
            'yc_rt=rt-v1; Path=/api/v1/web-auth; HttpOnly',
            'yc_did=did-1; Path=/api/v1/web-auth; HttpOnly',
          ],
        }
      );
    }
    if (url === '/api/v1/web-auth/refresh') {
      assert.match(cookie, /yc_rt=rt-v/);
      assert.match(cookie, /yc_did=did-1/);
      assert.equal(req.headers['x-yc-csrf'], 'csrf-token-123');
      refreshCount++;
      return sendJson(
        res,
        200,
        { user: { id: 'u-1', role: 'super_admin', loginName: 'demo-admin' }, deviceId: 'dev-1' },
        { 'Set-Cookie': [`yc_at=at-v${tokenVersion + refreshCount}; Path=/api/v1; HttpOnly`] }
      );
    }
    if (url === '/api/v1/web-auth/session') {
      if (cookie.includes('yc_at=at-v1')) {
        return sendJson(res, 401, { code: 'UNAUTHORIZED', message: 'access token expired' });
      }
      return sendJson(res, 200, { authenticated: true, user: { id: 'u-1', role: 'super_admin' }, deviceId: 'dev-1' });
    }
    if (url === '/api/v1/auth/change-password' && req.method === 'POST') {
      assert.equal(req.headers['x-yc-csrf'], 'csrf-token-123');
      tokenVersion++;
      res.writeHead(204);
      return res.end();
    }
    if (url.startsWith('/api/v1/fusion/customers')) {
      assert.equal(cookie.includes('yc_rt='), false);
      if (req.headers['x-client-version'] !== '3.1.0') {
        return sendJson(res, 426, { code: 'UPGRADE', details: { minimumClientVersion: '3.1.0' } });
      }
      return sendJson(res, 200, { items: [{ id: 'c-1', name: 'Acme' }], total: 1 });
    }
    sendJson(res, 404, { code: 'NOT_FOUND', url });
  });
  t.after(() => server.close());

  const sessionFile = path.join(dir, 'session.json');
  const config = resolveConfig({ configFile: path.join(dir, 'config.json'), origin: server.origin, sessionFile });
  const store = new SessionStore(sessionFile);
  const client = new YcHttpClient({ config, store });

  await runCommand('auth.login', { loginName: 'demo-admin', password: 'SuperSecretPassword!' }, { client });
  const disk = await fs.readFile(sessionFile, 'utf8');
  assert.equal(disk.includes('SuperSecretPassword!'), false, 'password must never be saved to disk');

  store.state.origins[server.origin].cookies.push({ name: 'yc_csrf', value: 'csrf-token-123', path: '/api/v1', expiresAt: null });

  const who = await runCommand('auth.whoami', {}, { client });
  assert.equal(who.authenticated, true);
  assert.equal(refreshCount, 1);

  const changed = await runCommand('auth.change-password', { currentPassword: 'old', newPassword: 'new' }, { client });
  assert.equal(changed.changed, true);
  assert.equal(changed.sessionRefreshed, true);
  assert.equal(refreshCount, 2);

  const list = await runCommand('customers.list', { limit: 10 }, { client });
  assert.equal(list.items[0].name, 'Acme');
});

test('Pilot red lines: no GET coalesce, no 401 refresh/retry, exact existing receipt & jump links using configured pilotOrigin', async (t) => {
  const dir = await makeTempDir();
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  let bindingHits = 0;
  let handoffHits = 0;
  let refreshHits = 0;
  let lastHandoffPost = null;

  const server = await startMockServer(async (req, res, rawBody) => {
    if (req.url === '/health/live') return sendJson(res, 200, { service: 'api', status: 'ok' });
    if (req.url === '/api/v1/web-auth/refresh') {
      refreshHits++;
      return sendJson(res, 200, {});
    }
    if (req.url === '/api/v1/fusion/pilot-bindings' && req.method === 'GET') {
      bindingHits++;
      await new Promise((r) => setTimeout(r, 40));
      return sendJson(res, 200, { version: 3, entries: [] });
    }
    if (req.url === '/api/v1/fusion/pilot-handoffs/f-fail' && req.method === 'GET') {
      handoffHits++;
      return sendJson(res, 401, { code: 'UNAUTHORIZED' });
    }
    if (req.url === '/api/v1/fusion/pilot-handoffs/f-submitted' && req.method === 'GET') {
      return sendJson(res, 200, {
        customerId: 'c-1',
        existing: { state: 'submitted', projectId: 9982, projectNumber: 'PRJ-2026-02', error: null },
        targets: [],
      });
    }
    if (req.url === '/api/v1/fusion/pilot-handoffs/f-draft' && req.method === 'GET') {
      return sendJson(res, 200, {
        customerId: 'c-1',
        existing: { state: 'draft', projectId: 9981, projectNumber: null, error: null },
        targets: [],
      });
    }
    if (req.url === '/api/v1/fusion/pilot-handoffs/f-pending' && req.method === 'GET') {
      return sendJson(res, 200, {
        customerId: 'c-1',
        existing: { state: 'pending', projectId: null, targetProjectId: 7777, error: null },
        targets: [],
      });
    }
    if (req.url === '/api/v1/fusion/pilot-handoffs/f-err' && req.method === 'GET') {
      return sendJson(res, 200, {
        customerId: 'c-1',
        existing: { state: 'submitted', projectId: 9982, error: 'bridge timeout' },
        targets: [],
      });
    }
    if (req.url === '/api/v1/fusion/pilot-handoffs/f-supp' && req.method === 'POST') {
      lastHandoffPost = { headers: req.headers, body: JSON.parse(rawBody.toString('utf8')) };
      return sendJson(res, 200, { state: 'pending', projectId: null, targetProjectId: 5001, error: null });
    }
    sendJson(res, 404, {});
  });
  t.after(() => server.close());

  const config = resolveConfig({
    configFile: path.join(dir, 'config.json'),
    origin: server.origin,
    pilotOrigin: 'https://pilot.example.invalid',
    sessionFile: path.join(dir, 'session.json'),
  });
  const store = new SessionStore(config.sessionFile);
  store.state.origins[server.origin] = { cookies: [{ name: 'yc_at', value: 'at', path: '/' }, { name: 'yc_csrf', value: 'c1', path: '/' }] };
  store.loaded = true;
  const client = new YcHttpClient({ config, store });

  await Promise.all([
    runCommand('pilot.bindings-get', {}, { client }),
    runCommand('pilot.bindings-get', {}, { client }),
  ]);
  assert.equal(bindingHits, 2);

  await assert.rejects(() => runCommand('pilot.handoff-get', { followupId: 'f-fail' }, { client }), { status: 401 });
  assert.equal(handoffHits, 1);
  assert.equal(refreshHits, 0);

  const sub = await runCommand('pilot.handoff-get', { followupId: 'f-submitted' }, { client });
  assert.deepEqual(sub.links, { projectUrl: 'https://pilot.example.invalid/#projects/9982' });

  const dr = await runCommand('pilot.handoff-get', { followupId: 'f-draft' }, { client });
  assert.deepEqual(dr.links, { demandUrl: 'https://pilot.example.invalid/#demands/9981' });

  const pend = await runCommand('pilot.handoff-get', { followupId: 'f-pending' }, { client });
  assert.equal(pend.links, undefined);

  const errRes = await runCommand('pilot.handoff-get', { followupId: 'f-err' }, { client });
  assert.equal(errRes.links, undefined);

  const hKey = '33333333-3333-4333-8333-333333333333';
  const supp = await runCommand(
    'pilot.handoff-submit',
    { followupId: 'f-supp', intent: 'submit', targetProjectId: 5001, description: '补充图纸参数', reason: '客户新增材质要求', idempotencyKey: hKey },
    { client }
  );
  assert.equal(lastHandoffPost.headers['idempotency-key'], hKey);
  assert.equal(lastHandoffPost.body.targetProjectId, 5001);
  assert.equal(supp.links, undefined);

  await assert.rejects(
    () => runCommand('pilot.handoff-submit', { followupId: 'f-supp', intent: 'submit', targetProjectId: '5001' }, { client }),
    { code: 'VALIDATION_ERROR' }
  );
});

test('products.update omits allowedAccountIds when unset; products.library-update preserves existing fields', async (t) => {
  const dir = await makeTempDir();
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  let lastPatch = null;
  let lastLibraryPut = null;
  const server = await startMockServer((req, res, rawBody) => {
    if (req.url === '/health/live') return sendJson(res, 200, { service: 'api', status: 'ok' });
    if (req.url === '/api/v1/fusion/categories/cat-1' && req.method === 'PATCH') {
      lastPatch = JSON.parse(rawBody.toString('utf8'));
      return sendJson(res, 200, { ok: true, item: { id: 'cat-1', version: 2 } });
    }
    if (req.url === '/api/v1/fusion/categories/cat-1/profile' && req.method === 'GET') {
      return sendJson(res, 200, {
        category: {
          id: 'cat-1',
          version: 2,
          gallery: [{ fileId: 'img-1', thumbnailFileId: 'thumb-1' }],
          documents: [{ id: 'doc-1' }],
        },
        profile: { summary: '旧说明' },
      });
    }
    if (req.url === '/api/v1/fusion/categories/cat-1/library' && req.method === 'PUT') {
      lastLibraryPut = JSON.parse(rawBody.toString('utf8'));
      return sendJson(res, 200, { ok: true });
    }
    sendJson(res, 404, {});
  });
  t.after(() => server.close());

  const config = resolveConfig({ configFile: path.join(dir, 'config.json'), origin: server.origin, sessionFile: path.join(dir, 'session.json') });
  const store = new SessionStore(config.sessionFile);
  store.state.origins[server.origin] = { cookies: [{ name: 'yc_at', value: 'at', path: '/' }, { name: 'yc_csrf', value: 'c1', path: '/' }] };
  store.loaded = true;
  const client = new YcHttpClient({ config, store });

  await runCommand('products.update', { categoryId: 'cat-1', expectedVersion: 1, grossMarginBps: 2500 }, { client });
  assert.equal(Object.hasOwn(lastPatch, 'allowedAccountIds'), false, 'must NOT wipe assignments');
  assert.equal(Object.hasOwn(lastPatch, 'name'), false);
  assert.equal(lastPatch.grossMarginBps, 2500);

  await runCommand('products.library-update', { categoryId: 'cat-1', expectedVersion: 2, group: 'finished', summary: '新说明' }, { client });
  assert.deepEqual(lastLibraryPut.gallery, [{ fileId: 'img-1', thumbnailFileId: 'thumb-1' }]);
  assert.deepEqual(lastLibraryPut.documents, [{ id: 'doc-1' }]);
  assert.deepEqual(lastLibraryPut.profile, { summary: '新说明' });
});

test('customers.followup-save, followup-priority, and explicit customers.transfer validation', async (t) => {
  const dir = await makeTempDir();
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const seen = [];
  const server = await startMockServer((req, res, rawBody) => {
    seen.push({ method: req.method, url: req.url, body: rawBody.length ? JSON.parse(rawBody.toString('utf8')) : null });
    sendJson(res, 200, { ok: true });
  });
  t.after(() => server.close());

  const config = resolveConfig({ configFile: path.join(dir, 'config.json'), origin: server.origin, sessionFile: path.join(dir, 'session.json') });
  const store = new SessionStore(config.sessionFile);
  store.state.origins[server.origin] = { cookies: [{ name: 'yc_at', value: 'at', path: '/' }, { name: 'yc_csrf', value: 'c1', path: '/' }] };
  store.loaded = true;
  const client = new YcHttpClient({ config, store });

  await assert.rejects(() => runCommand('customers.transfer', { customerId: 'c-1', expectedVersion: 1, asAdmin: true }, { client }), {
    code: 'VALIDATION_ERROR',
  });
  await runCommand('customers.transfer', { customerId: 'c-1', expectedVersion: 1, releaseToPublic: true }, { client });
  assert.equal(seen[0].url, '/api/v1/admin/customers/c-1/assignment');
  assert.equal(seen[0].body.toUserId, null);

  await runCommand('customers.followup-save', { customerId: 'c-1', expectedVersion: 3, followups: [] }, { client });
  assert.equal(seen[1].body.expectedVersion, 3);

  await runCommand(
    'customers.followup-priority',
    { followupId: 'f-1', customerId: 'c-1', priority: 'urgent', expectedVersion: 2, customerExpectedVersion: 4 },
    { client }
  );
  assert.equal(seen[2].body.customerId, 'c-1');
  assert.equal(seen[2].body.customerExpectedVersion, 4);
});

test('Attachment upload rewrites /local-files/* to active origin, uses fresh idempotency keys, and download verifies SHA-256', async (t) => {
  const dir = await makeTempDir();
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  assert.equal(
    resolveSignedUrl('https://wan.example.invalid:8443/local-files/obj/1?Expires=99&proof=abc', 'https://lan.example.invalid:8443'),
    'https://lan.example.invalid:8443/local-files/obj/1?Expires=99&proof=abc'
  );
  assert.equal(
    resolveSignedUrl('https://wan.example.invalid:8443/api/v1/local-files/obj/1?proof=abc', 'https://lan.example.invalid:8443'),
    'https://lan.example.invalid:8443/api/v1/local-files/obj/1?proof=abc'
  );

  const samplePath = path.join(dir, 'quote.pdf');
  const sampleBuf = Buffer.from('%PDF-1.4\nhello cli\n');
  const sampleSha = crypto.createHash('sha256').update(sampleBuf).digest('hex');
  await fs.writeFile(samplePath, sampleBuf);

  const uploadKeys = [];
  let badSha = false;
  const server = await startMockServer((req, res) => {
    if (req.url === '/api/v1/files/upload-requests') {
      uploadKeys.push(req.headers['idempotency-key']);
      return sendJson(res, 201, {
        uploads: [{
          file: { id: 'f-99', status: 'pending', sha256: sampleSha, sizeBytes: sampleBuf.length },
          uploadRequired: true,
          uploadUrl: 'https://wrong-wan.invalid:8443/local-files/put/f-99?proof=1',
        }],
      });
    }
    if (req.url === '/local-files/put/f-99?proof=1' && req.method === 'PUT') {
      res.writeHead(200);
      return res.end();
    }
    if (req.url === '/api/v1/files/f-99/complete') {
      return sendJson(res, 200, { file: { id: 'f-99', status: 'ready', sha256: sampleSha, sizeBytes: sampleBuf.length } });
    }
    if (req.url === '/api/v1/files/customer-attachments/upload-workflow') {
      return sendJson(res, 200, { ok: true, fileId: 'f-99' });
    }
    if (req.url === '/api/v1/files/f-99/download') {
      return sendJson(res, 200, {
        file: { id: 'f-99', sha256: badSha ? '0'.repeat(64) : sampleSha },
        downloadUrl: 'https://wrong-wan.invalid:8443/local-files/get/f-99?proof=2',
      });
    }
    if (req.url === '/local-files/get/f-99?proof=2') {
      res.writeHead(200, { 'Content-Type': 'application/pdf' });
      return res.end(sampleBuf);
    }
    sendJson(res, 404, {});
  });
  t.after(() => server.close());

  const config = resolveConfig({ configFile: path.join(dir, 'config.json'), origin: server.origin, sessionFile: path.join(dir, 'session.json') });
  const store = new SessionStore(config.sessionFile);
  store.state.origins[server.origin] = { cookies: [{ name: 'yc_at', value: 'at', path: '/' }, { name: 'yc_csrf', value: 'c1', path: '/' }] };
  store.loaded = true;
  const client = new YcHttpClient({ config, store });

  await runCommand('customers.file-upload', { customerId: 'c-1', file: samplePath }, { client });
  await runCommand('customers.file-upload', { customerId: 'c-1', file: samplePath }, { client });
  assert.equal(uploadKeys.length, 2);
  assert.notEqual(uploadKeys[0], uploadKeys[1], 'each upload registration must use a fresh Idempotency-Key');

  const outPath = path.join(dir, 'out.pdf');
  const dl = await runCommand('customers.file-download', { fileId: 'f-99', out: outPath }, { client });
  assert.equal(dl.sha256, sampleSha);

  badSha = true;
  await assert.rejects(() => runCommand('customers.file-download', { fileId: 'f-99', out: outPath }, { client }), {
    code: 'CHECKSUM_MISMATCH',
  });
});

test('MCP stdio server excludes password tools, handles newline JSON and Content-Length framing', async (t) => {
  const dir = await makeTempDir();
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const server = await startMockServer((req, res) => {
    if (req.url.startsWith('/api/v1/fusion/categories')) return sendJson(res, 200, { items: [{ id: 'cat-1', name: '电机' }] });
    sendJson(res, 404, {});
  });
  t.after(() => server.close());

  const tools = buildMcpTools();
  assert.equal(tools.some((tool) => tool.name === 'yc_auth_login'), false);
  assert.equal(tools.some((tool) => tool.name === 'yc_auth_change_password'), false);

  const input1 = new PassThrough();
  const output1 = new PassThrough();
  let raw1 = '';
  output1.on('data', (c) => { raw1 += c.toString('utf8'); });
  const s1 = startMcpStdioServer({ input: input1, output: output1, configOverrides: { configFile: path.join(dir, 'c1.json'), origin: server.origin, sessionFile: path.join(dir, 's1.json') } });
  input1.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }) + '\n');
  input1.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  input1.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n');
  input1.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: mcpToolName('products.list'), arguments: {} } }) + '\n');
  input1.write(JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'yc_auth_login', arguments: { loginName: 'a', password: 'b' } } }) + '\n');
  input1.end();
  await s1.done();

  const lines = raw1.trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 4);
  assert.equal(lines[1].result.tools.length, tools.length);
  assert.equal(lines[2].result.structuredContent.items[0].name, '电机');
  assert.equal(lines[3].result.isError, true);
  assert.equal(JSON.parse(lines[3].result.content[0].text).code, 'MCP_FORBIDDEN');

  const input2 = new PassThrough();
  const output2 = new PassThrough();
  let raw2 = '';
  output2.on('data', (c) => { raw2 += c.toString('utf8'); });
  const s2 = startMcpStdioServer({ input: input2, output: output2, configOverrides: { configFile: path.join(dir, 'c2.json'), origin: server.origin, sessionFile: path.join(dir, 's2.json') } });
  const req2 = JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'ping' });
  input2.write(`\r\nContent-Length: ${Buffer.byteLength(req2, 'utf8')}\r\n\r\n${req2}`);
  input2.end();
  await s2.done();
  assert.match(raw2, /^Content-Length: \d+\r\n\r\n/);
  assert.equal(JSON.parse(raw2.split('\r\n\r\n')[1]).id, 9);
});

test('CLI binary parses --dry-run false properly and supports --password-stdin', async (t) => {
  const dir = await makeTempDir();
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  let loginBody = null;
  const server = await startMockServer((req, res, rawBody) => {
    if (req.url === '/api/v1/web-auth/login') {
      loginBody = JSON.parse(rawBody.toString('utf8'));
      return sendJson(res, 200, { user: { id: 'u-1' }, deviceId: 'd-1' }, { 'Set-Cookie': ['yc_at=a; Path=/api/v1', 'yc_csrf=c; Path=/'] });
    }
    sendJson(res, 404, {});
  });
  t.after(() => server.close());

  const sessionFile = path.join(dir, 'cli-session.json');
  const configFile = path.join(dir, 'cli-config.json');
  const child = spawn(process.execPath, [
    CLI_BIN, 'auth', 'login',
    '--origin', server.origin,
    '--config', configFile,
    '--session', sessionFile,
    '--login-name', 'demo-admin',
    '--password-stdin',
    '--dry-run', 'false',
  ], { stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdin.end('--pw-starts-with-dashes\n');
  let stdout = '';
  for await (const chunk of child.stdout) stdout += chunk.toString('utf8');
  const code = await new Promise((r) => child.on('close', r));
  assert.equal(code, 0);
  const parsed = JSON.parse(stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.meta.dryRun, false);
  assert.equal(loginBody.password, '--pw-starts-with-dashes');

  const { stdout: schemaOut } = await execFileAsync(process.execPath, [CLI_BIN, 'schema']);
  assert.equal(JSON.parse(schemaOut).data.count, REGISTRY.length);

  await assert.rejects(
    () => execFileAsync(process.execPath, [CLI_BIN, 'nope', 'missing']),
    (err) => err.code === 2 && JSON.parse(err.stdout).error.code === 'UNKNOWN_COMMAND'
  );
});
