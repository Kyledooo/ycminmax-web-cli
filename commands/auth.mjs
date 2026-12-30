import { dryRunPreview, CliError, newIdempotencyKey } from '../core/guards.mjs';
import { probeHealth } from '../core/session.mjs';

function qs(obj) {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined && v !== null && v !== '') params.set(k, String(v));
  }
  const s = params.toString();
  return s ? `?${s}` : '';
}

export const authCommands = [
  {
    name: 'system.health',
    group: 'system',
    description: '探测已配置的内网/外网正式服务健康状态与当前选定入口',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/health/live', source: 'api' }],
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run(_args, { client }) {
      const [lan, wan] = await Promise.all([
        probeHealth(client.config.lanOrigin, client.config.lanTimeoutMs, client.fetchImpl),
        probeHealth(client.config.wanOrigin, client.config.timeoutMs, client.fetchImpl),
      ]);
      let selected = null;
      let configured = true;
      try {
        selected = await client.ensureOrigin();
      } catch (err) {
        if (err?.code === 'CONFIG_REQUIRED') configured = false;
        else throw err;
      }
      return {
        configured,
        selectedOrigin: selected,
        lan,
        wan,
        configFile: client.config.configFile,
        sessionFile: client.store.sessionFile,
      };
    },
  },
  {
    name: 'auth.login',
    group: 'auth',
    mcpExposed: false,
    description: '登录正式网页版账号并仅保存会话 Cookie（不保存密码；建议用 --password-stdin 或 YC_CLI_PASSWORD）',
    readOnly: false,
    contracts: [{ method: 'POST', path: '/web-auth/login', source: 'api' }],
    inputSchema: {
      type: 'object',
      required: ['loginName', 'password'],
      properties: {
        loginName: { type: 'string', description: '登录账号' },
        password: { type: 'string', description: '登录密码（不落盘；可用 --password-stdin 传入）' },
        deviceName: { type: 'string', description: '可选设备名称' },
      },
      additionalProperties: false,
    },
    async run(args, { client, dryRun }) {
      const origin = await client.ensureOrigin();
      const body = {
        loginName: String(args.loginName || '').trim(),
        password: String(args.password || ''),
        deviceName: args.deviceName || `YC-CLI (${process.platform})`,
      };
      if (!body.loginName || !body.password) {
        throw new CliError('VALIDATION_ERROR', 'loginName 和 password 必填');
      }
      if (dryRun) return dryRunPreview('auth.login', { method: 'POST', origin, path: '/api/v1/web-auth/login', body: { ...body, password: '***' } });
      const data = await client.request('web-auth/login', { method: 'POST', body, origin, noRefresh: true });
      client.store.setIdentity(origin, {
        user: data?.user || null,
        deviceId: data?.deviceId || '',
        clientVersion: client.activeClientVersion,
      });
      await client.store.save();
      return { origin, authenticated: true, user: data?.user, deviceId: data?.deviceId };
    },
  },
  {
    name: 'auth.logout',
    group: 'auth',
    description: '退出登录并清除本机保存的会话 Cookie',
    readOnly: false,
    contracts: [{ method: 'POST', path: '/web-auth/logout', source: 'api' }],
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run(_args, { client, dryRun }) {
      const origin = await client.ensureOrigin();
      if (dryRun) return dryRunPreview('auth.logout', { method: 'POST', origin, path: '/api/v1/web-auth/logout' });
      try {
        await client.request('web-auth/logout', { method: 'POST', noRefresh: true });
      } catch {
        // Clear local session even if server session already expired.
      }
      await client.store.clear(origin);
      return { origin, loggedOut: true };
    },
  },
  {
    name: 'auth.whoami',
    group: 'auth',
    description: '查看当前登录账号、权限与入口会话状态（yc_at 过期时自动刷新一次）',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/web-auth/session', source: 'api' }],
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run(_args, { client }) {
      const origin = await client.ensureOrigin();
      const data = await client.request('web-auth/session', { method: 'GET', coalesce: false });
      return { origin, ...data };
    },
  },
  {
    name: 'auth.change-password',
    group: 'auth',
    mcpExposed: false,
    description: '修改当前账号登录密码并自动刷新当前会话（仅限本地 CLI 执行）',
    readOnly: false,
    contracts: [{ method: 'POST', path: '/auth/change-password', source: 'api' }],
    inputSchema: {
      type: 'object',
      required: ['currentPassword', 'newPassword'],
      properties: {
        currentPassword: { type: 'string', description: '当前密码' },
        newPassword: { type: 'string', description: '新密码' },
      },
      additionalProperties: false,
    },
    async run(args, { client, dryRun }) {
      const body = { currentPassword: args.currentPassword, newPassword: args.newPassword };
      if (dryRun) return dryRunPreview('auth.change-password', { method: 'POST', path: '/api/v1/auth/change-password', body: { currentPassword: '***', newPassword: '***' } });
      await client.request('auth/change-password', { method: 'POST', body });
      let sessionRefreshed = false;
      try {
        await client.refreshSession();
        sessionRefreshed = true;
      } catch {}
      return { changed: true, sessionRefreshed };
    },
  },
  {
    name: 'auth.devices',
    group: 'auth',
    description: '列出当前账号已登录设备',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/auth/devices', source: 'api' }],
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run(_args, { client }) {
      return client.request('auth/devices', { method: 'GET', coalesce: false });
    },
  },
  {
    name: 'auth.device-revoke',
    group: 'auth',
    description: '吊销指定设备登录会话',
    readOnly: false,
    contracts: [{ method: 'POST', path: '/auth/devices/:id/revoke', source: 'api' }],
    inputSchema: {
      type: 'object',
      required: ['deviceId'],
      properties: { deviceId: { type: 'string', description: '设备 UUID' } },
      additionalProperties: false,
    },
    async run(args, { client, dryRun }) {
      const path = `auth/devices/${encodeURIComponent(args.deviceId)}/revoke`;
      if (dryRun) return dryRunPreview('auth.device-revoke', { method: 'POST', path: `/api/v1/${path}` });
      await client.request(path, { method: 'POST', headers: { 'Idempotency-Key': newIdempotencyKey() } });
      return { revoked: true, deviceId: args.deviceId };
    },
  },
  {
    name: 'system.schema',
    group: 'system',
    description: '输出全部 CLI 命令与 MCP 工具的 JSON Schema 清单',
    readOnly: true,
    contracts: [],
    inputSchema: {
      type: 'object',
      properties: { group: { type: 'string', description: '可选：按模块过滤' } },
      additionalProperties: false,
    },
    async run(args, { registry }) {
      const list = registry
        .filter((cmd) => !args.group || cmd.group === args.group)
        .map((cmd) => ({
          name: cmd.name,
          mcpTool: cmd.mcpExposed === false || cmd.name === 'system.schema' ? null : `yc_${cmd.name.replace(/[.-]/g, '_')}`,
          group: cmd.group,
          readOnly: cmd.readOnly,
          description: cmd.description,
          inputSchema: cmd.inputSchema,
          contracts: cmd.contracts,
        }));
      return { count: list.length, commands: list };
    },
  },
];

export { qs };
