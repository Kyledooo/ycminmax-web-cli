import { CliError, dryRunPreview, newIdempotencyKey } from '../core/guards.mjs';
import { downloadDirect, readLocalFileMeta } from '../core/files.mjs';
import { qs } from './auth.mjs';

function validateArchiveScope(args) {
  const scope = args.scope || 'mine';
  if (scope === 'company') {
    if (!args.customerId || !args.productMapId) {
      throw new CliError('VALIDATION_ERROR', 'scope=company 时 customerId 和 productMapId 必填');
    }
  } else if (args.customerId || args.productMapId) {
    throw new CliError('VALIDATION_ERROR', 'scope=mine 时禁止传入 customerId 或 productMapId');
  }
  return scope;
}

export const mailCommands = [
  {
    name: 'mail.summary',
    group: 'mail',
    description: '获取 Titan 邮件任务摘要状态',
    readOnly: true,
    contracts: [{ method: 'GET', path: 'GET summary', source: 'titan' }],
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run(_args, { client }) {
      return client.request('titan/summary', { method: 'GET', coalesce: false });
    },
  },
  {
    name: 'mail.state',
    group: 'mail',
    description: '读取完整发信工作台状态（账号、任务、归档、helper 在线状态）',
    readOnly: true,
    contracts: [{ method: 'GET', path: 'GET state', source: 'titan' }],
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run(_args, { client }) {
      return client.request('titan/state', { method: 'GET', coalesce: false });
    },
  },
  {
    name: 'mail.audience',
    group: 'mail',
    description: '分页读取可发信收件人名单',
    readOnly: true,
    contracts: [{ method: 'GET', path: 'GET audience', source: 'titan' }],
    inputSchema: {
      type: 'object',
      properties: {
        offset: { type: 'integer', minimum: 0 },
        limit: { type: 'integer', minimum: 1, maximum: 500 },
        productId: { type: 'string' },
        companyId: { type: 'string' },
      },
      additionalProperties: false,
    },
    async run(args, { client }) {
      return client.request(`titan/audience${qs({ offset: args.offset ?? 0, limit: args.limit ?? 200, productId: args.productId, companyId: args.companyId })}`, { method: 'GET', coalesce: false });
    },
  },
  {
    name: 'mail.groups',
    group: 'mail',
    description: '读取收件人分组列表',
    readOnly: true,
    contracts: [{ method: 'GET', path: 'GET groups', source: 'titan' }],
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run(_args, { client }) {
      return client.request('titan/groups', { method: 'GET', coalesce: false });
    },
  },
  {
    name: 'mail.templates-public',
    group: 'mail',
    description: '读取公共发信模板',
    readOnly: true,
    contracts: [{ method: 'GET', path: 'GET public-templates', source: 'titan' }],
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run(_args, { client }) {
      return client.request('titan/public-templates', { method: 'GET', coalesce: false });
    },
  },
  {
    name: 'mail.templates-personal',
    group: 'mail',
    description: '读取当前账号个人邮件模板',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/mail/private/', source: 'api' }],
    inputSchema: {
      type: 'object',
      properties: { channel: { type: 'string', enum: ['shared', 'foxmail', 'webmail'] } },
      additionalProperties: false,
    },
    async run(args, { client }) {
      const ch = args.channel || 'shared';
      return client.request(`mail/private/${encodeURIComponent(ch)}/templates`, { method: 'GET', coalesce: false });
    },
  },
  {
    name: 'mail.legacy-campaigns',
    group: 'mail',
    description: '读取历史桌面发信任务记录',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/mail/private/', source: 'api' }],
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run(_args, { client }) {
      return client.request('mail/private/webmail/campaigns', { method: 'GET', coalesce: false });
    },
  },
  {
    name: 'mail.eligibility',
    group: 'mail',
    description: '批量校验邮箱发信资格（冷却期/退订/占用/永久退信）',
    readOnly: true,
    contracts: [{ method: 'POST', path: 'POST eligibility', source: 'titan' }],
    inputSchema: {
      type: 'object',
      required: ['emails'],
      properties: {
        emails: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 1000 },
      },
      additionalProperties: false,
    },
    async run(args, { client }) {
      return client.request('titan/eligibility', { method: 'POST', body: { emails: args.emails } });
    },
  },
  {
    name: 'mail.job-create',
    group: 'mail',
    description: '创建发信任务（支持 server SMTP 直发或 helper 扩展派发，自动补齐 status=waiting 与 createdAt）',
    readOnly: false,
    contracts: [{ method: 'POST', path: 'POST jobs', source: 'titan' }],
    inputSchema: {
      type: 'object',
      required: ['name', 'account', 'mode', 'subject', 'body', 'recipients'],
      properties: {
        id: { type: 'string', description: '可选任务 UUID（默认自动生成，兼作 Idempotency-Key）' },
        name: { type: 'string', description: '必填任务名称（<=998 字符）' },
        account: { type: 'string', description: '发件邮箱地址' },
        mode: { type: 'string', enum: ['server', 'helper'] },
        deviceId: { type: 'string', description: 'helper 模式设备 ID' },
        subject: { type: 'string' },
        body: { type: 'string' },
        bodyHtml: { type: 'string' },
        imageLayout: { type: 'integer', enum: [1, 2, 3, 4], description: '仅在提供 bodyHtml 时生效' },
        hourly: { type: 'integer', minimum: 1, maximum: 200, description: '每小时发送上限（1..200，默认 20）' },
        createdAt: { type: 'string', description: '可选 ISO-8601 时间戳（默认当前 UTC 时间）' },
        scheduledAt: { type: 'string', description: '可选定时发送 ISO-8601 时间戳' },
        templateId: { type: 'string' },
        templateName: { type: 'string' },
        timeZone: { type: 'string' },
        recipients: { type: 'array', items: { type: 'object' }, minItems: 1 },
        attachments: { type: 'array', items: { type: 'object' } },
      },
      additionalProperties: false,
    },
    async run(args, { client, dryRun }) {
      const id = args.id || newIdempotencyKey();
      const body = {
        ...args,
        id,
        status: 'waiting',
        hourly: args.hourly ?? 20,
        createdAt: args.createdAt || new Date().toISOString(),
      };
      if (dryRun) return dryRunPreview('mail.job-create', { method: 'POST', path: '/api/v1/titan/jobs', body });
      return client.request('titan/jobs', {
        method: 'POST',
        headers: { 'Idempotency-Key': id },
        body,
      });
    },
  },
  {
    name: 'mail.job-control',
    group: 'mail',
    description: '控制发信任务（paused/waiting/cancelled/deleted/retry/edit；deleted/edit/retry 必填 version，edit 必填 patch）',
    readOnly: false,
    contracts: [{ method: 'POST', path: 'POST control', source: 'titan' }],
    inputSchema: {
      type: 'object',
      required: ['jobId', 'status'],
      properties: {
        jobId: { type: 'string' },
        status: { type: 'string', enum: ['paused', 'waiting', 'cancelled', 'deleted', 'retry', 'edit'] },
        version: { type: 'integer', minimum: 0, description: 'deleted/edit/retry 必填，其余操作建议传入' },
        patch: { type: 'object', description: 'status=edit 时必填（含 name/subject/body/bodyHtml/attachments/imageLayout/templateId/templateName/hourly）' },
      },
      additionalProperties: false,
    },
    async run(args, { client, dryRun }) {
      if (['deleted', 'edit', 'retry'].includes(args.status) && args.version === undefined) {
        throw new CliError('VALIDATION_ERROR', `status=${args.status} 必须传入 version`);
      }
      if (args.status === 'edit' && (!args.patch || typeof args.patch !== 'object')) {
        throw new CliError('VALIDATION_ERROR', 'status=edit 必须传入 patch 对象');
      }
      const body = {
        jobId: args.jobId,
        status: args.status,
        ...(args.version !== undefined ? { version: args.version } : {}),
        ...(args.patch !== undefined ? { patch: args.patch } : {}),
      };
      if (dryRun) return dryRunPreview('mail.job-control', { method: 'POST', path: '/api/v1/titan/control', body });
      return client.request('titan/control', {
        method: 'POST',
        headers: { 'Idempotency-Key': newIdempotencyKey() },
        body,
      });
    },
  },
  {
    name: 'mail.job-review',
    group: 'mail',
    description: '人工裁定待核实投递回执（需传 status=sent|failed 与核实依据 evidence）',
    readOnly: false,
    contracts: [{ method: 'POST', path: 'POST review', source: 'titan' }],
    inputSchema: {
      type: 'object',
      required: ['jobId', 'email', 'status', 'evidence'],
      properties: {
        jobId: { type: 'string' },
        email: { type: 'string' },
        status: { type: 'string', enum: ['sent', 'failed'] },
        evidence: { type: 'string', description: '非空核实依据（<=1000 字符）' },
        messageId: { type: 'string', description: '可选邮件 Message-ID' },
      },
      additionalProperties: false,
    },
    async run(args, { client, dryRun }) {
      if (!String(args.evidence || '').trim()) {
        throw new CliError('VALIDATION_ERROR', 'evidence 不能为空');
      }
      const body = {
        jobId: args.jobId,
        email: args.email,
        status: args.status,
        evidence: args.evidence,
        ...(args.messageId ? { messageId: args.messageId } : {}),
      };
      if (dryRun) return dryRunPreview('mail.job-review', { method: 'POST', path: '/api/v1/titan/review', body });
      return client.request('titan/review', {
        method: 'POST',
        headers: { 'Idempotency-Key': newIdempotencyKey() },
        body,
      });
    },
  },
  {
    name: 'mail.editor-save',
    group: 'mail',
    description: '保存发信编辑器数据（draft/templates/groups/filters）',
    readOnly: false,
    contracts: [{ method: 'PUT', path: 'PUT editor', source: 'titan' }],
    inputSchema: {
      type: 'object',
      required: ['kind', 'value', 'revision'],
      properties: {
        kind: { type: 'string', enum: ['draft', 'templates', 'groups', 'filters'] },
        value: { type: ['object', 'array', 'null'] },
        revision: { type: 'integer', minimum: 0 },
      },
      additionalProperties: false,
    },
    async run(args, { client, dryRun }) {
      const body = { kind: args.kind, value: args.value, revision: args.revision };
      if (dryRun) return dryRunPreview('mail.editor-save', { method: 'PUT', path: '/api/v1/titan/editor', body });
      return client.request('titan/editor', {
        method: 'PUT',
        headers: { 'Idempotency-Key': newIdempotencyKey() },
        body,
      });
    },
  },
  {
    name: 'mail.suppress',
    group: 'mail',
    description: '将邮箱加入或移出退订/抑制名单',
    readOnly: false,
    contracts: [{ method: 'POST', path: 'POST suppress', source: 'titan' }],
    inputSchema: {
      type: 'object',
      required: ['email'],
      properties: {
        email: { type: 'string' },
        remove: { type: 'boolean', description: 'true 表示移出退订名单，默认 false 加入' },
      },
      additionalProperties: false,
    },
    async run(args, { client, dryRun }) {
      const body = { email: args.email, remove: args.remove === true };
      if (dryRun) return dryRunPreview('mail.suppress', { method: 'POST', path: '/api/v1/titan/suppress', body });
      return client.request('titan/suppress', {
        method: 'POST',
        headers: { 'Idempotency-Key': newIdempotencyKey() },
        body,
      });
    },
  },
  {
    name: 'mail.file-upload',
    group: 'mail',
    description: '上传邮件附件（--file，最大 25 MB）',
    readOnly: false,
    contracts: [{ method: 'POST', path: 'POST files', source: 'titan' }],
    inputSchema: {
      type: 'object',
      required: ['file'],
      properties: { file: { type: 'string', description: '本地文件路径' } },
      additionalProperties: false,
    },
    async run(args, { client, dryRun }) {
      if (dryRun) return dryRunPreview('mail.file-upload', { method: 'POST', path: '/api/v1/titan/files', file: args.file });
      const file = await readLocalFileMeta(args.file, { maxBytes: 25 * 1024 * 1024 });
      return client.request(`titan/files?name=${encodeURIComponent(file.name)}`, {
        method: 'POST',
        headers: { 'Content-Type': file.mediaType, 'Idempotency-Key': newIdempotencyKey() },
        body: file.buffer,
        timeoutMs: 120_000,
      });
    },
  },
  {
    name: 'mail.file-download',
    group: 'mail',
    description: '下载发信任务附件到本地（--out）',
    readOnly: true,
    contracts: [{ method: 'GET', path: 'GET files/', source: 'titan' }],
    inputSchema: {
      type: 'object',
      required: ['fileId', 'out'],
      properties: {
        fileId: { type: 'string' },
        out: { type: 'string' },
      },
      additionalProperties: false,
    },
    async run(args, { client }) {
      return downloadDirect(client, `titan/files/${encodeURIComponent(args.fileId)}`, args.out);
    },
  },
  {
    name: 'mail.archive-list',
    group: 'mail',
    description: '查询本人或指定客户的已发邮件归档列表',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/api/v1/mail/archive', source: 'archive' }],
    inputSchema: {
      type: 'object',
      properties: {
        scope: { type: 'string', enum: ['mine', 'company'], default: 'mine' },
        customerId: { type: 'string' },
        productMapId: { type: 'string' },
        page: { type: 'integer', minimum: 1 },
        size: { type: 'integer', minimum: 1, maximum: 100 },
        query: { type: 'string' },
        dateFrom: { type: 'string' },
        dateTo: { type: 'string' },
        templateName: { type: 'string' },
        campaignName: { type: 'string' },
      },
      additionalProperties: false,
    },
    async run(args, { client }) {
      const scope = validateArchiveScope(args);
      return client.request(`mail/archive${qs({ ...args, scope })}`, { method: 'GET', coalesce: false });
    },
  },
  {
    name: 'mail.archive-get',
    group: 'mail',
    description: '查看单封归档邮件正文与附件列表',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/api/v1/mail/archive', source: 'archive' }],
    inputSchema: {
      type: 'object',
      required: ['recordId'],
      properties: {
        recordId: { type: 'string' },
        scope: { type: 'string', enum: ['mine', 'company'], default: 'mine' },
        customerId: { type: 'string' },
        productMapId: { type: 'string' },
      },
      additionalProperties: false,
    },
    async run(args, { client }) {
      const scope = validateArchiveScope(args);
      const q = qs({ scope, customerId: args.customerId, productMapId: args.productMapId });
      return client.request(`mail/archive/${encodeURIComponent(args.recordId)}${q}`, { method: 'GET', coalesce: false });
    },
  },
  {
    name: 'mail.archive-file-download',
    group: 'mail',
    description: '下载归档邮件附件并可选校验 SHA-256（--out）',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/api/v1/mail/archive', source: 'archive' }],
    inputSchema: {
      type: 'object',
      required: ['recordId', 'fileId', 'out'],
      properties: {
        recordId: { type: 'string' },
        fileId: { type: 'string' },
        out: { type: 'string' },
        sha256: { type: 'string' },
        scope: { type: 'string', enum: ['mine', 'company'], default: 'mine' },
        customerId: { type: 'string' },
        productMapId: { type: 'string' },
      },
      additionalProperties: false,
    },
    async run(args, { client }) {
      const scope = validateArchiveScope(args);
      const q = qs({ scope, customerId: args.customerId, productMapId: args.productMapId });
      return downloadDirect(client, `mail/archive/${encodeURIComponent(args.recordId)}/files/${encodeURIComponent(args.fileId)}${q}`, args.out, {
        expectedSha256: args.sha256,
      });
    },
  },
  {
    name: 'mail.helper-status',
    group: 'mail',
    description: '查看邮件助手（helper）能力与已配对扩展状态',
    readOnly: true,
    contracts: [
      { method: 'GET', path: '/api/v1/desk-agent/capabilities', source: 'office' },
      { method: 'GET', path: 'GET profiles', source: 'pairing' },
    ],
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run(_args, { client }) {
      const [capabilities, profiles] = await Promise.all([
        client.request('desk-agent/capabilities', { method: 'GET', coalesce: false }),
        client.request('desk-agent/profiles', { method: 'GET', coalesce: false }),
      ]);
      return { capabilities, profiles };
    },
  },
  {
    name: 'mail.helper-pair',
    group: 'mail',
    description: '生成邮件助手配对码（扩展本身仍需在浏览器完成安装配对）',
    readOnly: false,
    contracts: [{ method: 'POST', path: 'POST pair', source: 'pairing' }],
    inputSchema: {
      type: 'object',
      properties: {
        label: { type: 'string', description: '可选设备备注名（非空字符串）' },
        deviceId: { type: 'string', description: '可选已有设备 ID' },
      },
      additionalProperties: false,
    },
    async run(args, { client, dryRun }) {
      const body = {
        ...(args.label && String(args.label).trim() ? { label: String(args.label).trim() } : {}),
        ...(args.deviceId && String(args.deviceId).trim() ? { deviceId: String(args.deviceId).trim() } : {}),
      };
      if (dryRun) return dryRunPreview('mail.helper-pair', { method: 'POST', path: '/api/v1/desk-agent/pair', body });
      return client.request('desk-agent/pair', { method: 'POST', body });
    },
  },
  {
    name: 'mail.helper-unpair',
    group: 'mail',
    description: '解除指定邮件助手设备配对（传 pairId）',
    readOnly: false,
    contracts: [{ method: 'POST', path: 'POST unpair', source: 'pairing' }],
    inputSchema: {
      type: 'object',
      required: ['pairId'],
      properties: { pairId: { type: 'string', description: '已配对配置项 ID（来自 helper-status profiles）' } },
      additionalProperties: false,
    },
    async run(args, { client, dryRun }) {
      const body = { pairId: args.pairId };
      if (dryRun) return dryRunPreview('mail.helper-unpair', { method: 'POST', path: '/api/v1/desk-agent/unpair', body });
      return client.request('desk-agent/unpair', { method: 'POST', body });
    },
  },
  {
    name: 'mail.helper-cancel',
    group: 'mail',
    description: '取消进行中的邮件助手配对请求（传 enrollmentId）',
    readOnly: false,
    contracts: [{ method: 'POST', path: 'POST cancel', source: 'pairing' }],
    inputSchema: {
      type: 'object',
      required: ['enrollmentId'],
      properties: { enrollmentId: { type: 'string', description: '待配对令牌编号（来自 helper-pair 返回）' } },
      additionalProperties: false,
    },
    async run(args, { client, dryRun }) {
      const body = { enrollmentId: args.enrollmentId };
      if (dryRun) return dryRunPreview('mail.helper-cancel', { method: 'POST', path: '/api/v1/desk-agent/cancel', body });
      return client.request('desk-agent/cancel', { method: 'POST', body });
    },
  },
  {
    name: 'mail.helper-selection',
    group: 'mail',
    description: '更新邮件助手默认邮箱选择',
    readOnly: false,
    contracts: [{ method: 'POST', path: 'POST selection', source: 'pairing' }],
    inputSchema: {
      type: 'object',
      required: ['deviceId', 'revision', 'addresses'],
      properties: {
        deviceId: { type: 'string' },
        revision: { type: 'integer', minimum: 0 },
        addresses: { type: 'array', items: { type: 'string' } },
      },
      additionalProperties: false,
    },
    async run(args, { client, dryRun }) {
      const body = { deviceId: args.deviceId, revision: args.revision, addresses: args.addresses };
      if (dryRun) return dryRunPreview('mail.helper-selection', { method: 'POST', path: '/api/v1/desk-agent/selection', body });
      return client.request('desk-agent/selection', { method: 'POST', body });
    },
  },
];
