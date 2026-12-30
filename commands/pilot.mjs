import { CliError, dryRunPreview, isSyncedCloudMfgOrder, newIdempotencyKey, pilotLinksForOrder, pilotLinksForReceipt } from '../core/guards.mjs';
import { qs } from './auth.mjs';

/**
 * Cloud Manufacturing interop commands.
 * Permanent invariants:
 * - NEVER coalesce GET requests or auto-retry transient failures on pilot-* routes.
 * - ALWAYS preserve expectedVersion and idempotencyKey.
 * - Synced orders with sourceProjectNumber are ALWAYS read-only.
 * - Preserve exact direct jump rules using configured pilotOrigin:
 *     submitted -> {pilotOrigin}/#projects/{projectId}
 *     draft     -> {pilotOrigin}/#demands/{projectId}
 */
export const pilotCommands = [
  {
    name: 'pilot.bindings-get',
    group: 'pilot',
    description: '读取云获客账号与云制造 SE 账号互通绑定及版本号',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/fusion/pilot-bindings', source: 'interop' }],
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run(_args, { client }) {
      return client.request('fusion/pilot-bindings', { method: 'GET', coalesce: false, noRefresh: true });
    },
  },
  {
    name: 'pilot.bindings-search',
    group: 'pilot',
    description: '按 side=cloud|system 搜索两端可绑定账号',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/fusion/pilot-bindings/search', source: 'interop' }],
    inputSchema: {
      type: 'object',
      required: ['side', 'q'],
      properties: {
        side: { type: 'string', enum: ['cloud', 'system'] },
        q: { type: 'string', minLength: 1, maxLength: 100 },
      },
      additionalProperties: false,
    },
    async run(args, { client }) {
      const q = String(args.q || '').trim();
      if (!q || q.length > 100) throw new CliError('VALIDATION_ERROR', '搜索词长度须为 1-100');
      const params = new URLSearchParams({ kind: 'account', side: args.side, q });
      return client.request(`fusion/pilot-bindings/search?${params}`, { method: 'GET', coalesce: false, noRefresh: true });
    },
  },
  {
    name: 'pilot.bindings-set',
    group: 'pilot',
    description: '新增、修改或解除账号互通绑定（targetId 传正整数或 null 解除，保留 expectedVersion 与 idempotencyKey）',
    readOnly: false,
    contracts: [{ method: 'POST', path: '/fusion/pilot-bindings', source: 'interop' }],
    inputSchema: {
      type: 'object',
      required: ['sourceId', 'targetId', 'expectedVersion'],
      properties: {
        sourceId: { type: 'string', description: '云获客账号 UUID' },
        targetId: { type: ['integer', 'null'], minimum: 1, description: '云制造 SE 账号正整数 ID；解除绑定传 null' },
        expectedVersion: { type: 'integer', minimum: 1 },
        idempotencyKey: { type: 'string' },
      },
      additionalProperties: false,
    },
    async run(args, { client, dryRun }) {
      if (args.targetId !== null && (!Number.isSafeInteger(args.targetId) || args.targetId < 1)) {
        throw new CliError('VALIDATION_ERROR', 'targetId 必须是正整数或 null');
      }
      const idempotencyKey = args.idempotencyKey || newIdempotencyKey();
      const body = {
        kind: 'account',
        sourceId: args.sourceId,
        targetId: args.targetId,
        expectedVersion: args.expectedVersion,
        idempotencyKey,
      };
      if (dryRun) return dryRunPreview('pilot.bindings-set', { method: 'POST', path: '/api/v1/fusion/pilot-bindings', body });
      return client.request('fusion/pilot-bindings', {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body,
        noRefresh: true,
      });
    },
  },
  {
    name: 'pilot.handoff-get',
    group: 'pilot',
    description: '读取指定客户跟进记录转云制造的状态、回执（existing）与直达跳转链接',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/fusion/pilot-handoffs/:id', source: 'interop' }],
    inputSchema: {
      type: 'object',
      required: ['followupId'],
      properties: { followupId: { type: 'string' } },
      additionalProperties: false,
    },
    async run(args, { client }) {
      const data = await client.request(`fusion/pilot-handoffs/${encodeURIComponent(args.followupId)}`, {
        method: 'GET',
        coalesce: false,
        noRefresh: true,
      });
      const links = pilotLinksForReceipt(data?.existing, client.config.pilotOrigin);
      return Object.keys(links).length ? { ...data, links } : data;
    },
  },
  {
    name: 'pilot.handoff-submit',
    group: 'pilot',
    description: '将客户跟进转为云制造需求/保存草稿/补充已有项目（targetProjectId 为正整数）/失败重试',
    readOnly: false,
    contracts: [{ method: 'POST', path: '/fusion/pilot-handoffs/:id', source: 'interop' }],
    inputSchema: {
      type: 'object',
      required: ['followupId'],
      properties: {
        followupId: { type: 'string' },
        intent: { type: 'string', enum: ['submit', 'draft'], description: '新建/补充时必填；补充必须为 submit' },
        title: { type: 'string', description: '新建需求/草稿必填项目名称（<=120 字）' },
        description: { type: 'string', description: '新建或补充必填需求说明（<=10000 字）' },
        quantity: { type: ['integer', 'number'], description: '可选需求数量' },
        quantityText: { type: 'string', description: '可选需求数量文本' },
        expectedDeliveryDate: { type: 'string', description: '可选期望交期 YYYY-MM-DD' },
        targetProjectId: { type: 'integer', minimum: 1, description: '补充到已有项目时的云制造正整数项目 ID' },
        reason: { type: 'string', description: '补充已有项目时必填补充原因（<=1000 字）' },
        fileIds: { type: 'array', items: { type: 'string' }, description: '可选附件 fileId 列表' },
        retry: { type: 'boolean', description: '仅失败重试时传 true' },
        idempotencyKey: { type: 'string' },
      },
      additionalProperties: false,
    },
    async run(args, { client, dryRun }) {
      const idempotencyKey = args.idempotencyKey || newIdempotencyKey();
      const { followupId, idempotencyKey: _dropKey, ...rest } = args;
      const body = { ...rest, idempotencyKey };
      const path = `fusion/pilot-handoffs/${encodeURIComponent(followupId)}`;
      if (dryRun) return dryRunPreview('pilot.handoff-submit', { method: 'POST', path: `/api/v1/${path}`, body });
      const data = await client.request(path, {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body,
        noRefresh: true,
      });
      const links = pilotLinksForReceipt(data, client.config.pilotOrigin);
      return Object.keys(links).length ? { ...data, links } : data;
    },
  },
  {
    name: 'pilot.order-get',
    group: 'pilot',
    description: '只读查看云制造同步订单各分栏（lines/source-payments/source-plans/source-production/source-dispatches/source-signoffs，支持分页）',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/fusion/orders/:id', source: 'fusion' }],
    inputSchema: {
      type: 'object',
      required: ['orderId'],
      properties: {
        orderId: { type: 'string' },
        section: {
          type: 'string',
          enum: ['lines', 'source-payments', 'source-plans', 'source-production', 'source-dispatches', 'source-signoffs'],
          default: 'lines',
        },
        offset: { type: 'integer', minimum: 0 },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        accountId: { type: 'string' },
      },
      additionalProperties: false,
    },
    async run(args, { client }) {
      const q = qs({ section: args.section || 'lines', offset: args.offset, limit: args.limit, accountId: args.accountId });
      const data = await client.request(`fusion/orders/${encodeURIComponent(args.orderId)}${q}`, { method: 'GET', coalesce: false });
      const synced = isSyncedCloudMfgOrder(data);
      const links = pilotLinksForOrder(data, client.config.pilotOrigin);
      return {
        ...data,
        ...(synced ? { readOnly: true } : {}),
        ...(Object.keys(links).length ? { links } : {}),
      };
    },
  },
];
