import { dryRunPreview, newIdempotencyKey } from '../core/guards.mjs';
import { qs } from './auth.mjs';

export const teamCommands = [
  {
    name: 'team.users',
    group: 'team',
    description: '列出成员账号（管理员全量；transferEligible=true 可供移交选择）',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/admin/users', source: 'api' }],
    inputSchema: {
      type: 'object',
      properties: {
        q: { type: 'string', description: '姓名或登录名搜索词' },
        transferEligible: { type: 'boolean' },
        worktreeEligible: { type: 'boolean' },
      },
      additionalProperties: false,
    },
    async run(args, { client }) {
      return client.request(`admin/users${qs(args)}`, { method: 'GET', coalesce: false });
    },
  },
  {
    name: 'team.user-create',
    group: 'team',
    description: '新增团队成员账号（超级管理员）',
    readOnly: false,
    contracts: [{ method: 'POST', path: '/admin/users', source: 'api' }],
    inputSchema: {
      type: 'object',
      required: ['loginName', 'displayName', 'role'],
      properties: {
        loginName: { type: 'string' },
        displayName: { type: 'string' },
        role: { type: 'string', enum: ['staff', 'super_admin'] },
      },
      additionalProperties: false,
    },
    async run(args, { client, dryRun }) {
      const body = { loginName: args.loginName, displayName: args.displayName, role: args.role };
      if (dryRun) return dryRunPreview('team.user-create', { method: 'POST', path: '/api/v1/admin/users', body });
      return client.request('admin/users', { method: 'POST', headers: { 'Idempotency-Key': newIdempotencyKey() }, body });
    },
  },
  {
    name: 'team.user-update',
    group: 'team',
    description: '编辑成员姓名/登录名/角色或启停账号（超级管理员）',
    readOnly: false,
    contracts: [{ method: 'PATCH', path: '/admin/users/:id', source: 'api' }],
    inputSchema: {
      type: 'object',
      required: ['userId', 'expectedVersion'],
      properties: {
        userId: { type: 'string' },
        expectedVersion: { type: 'integer', minimum: 1 },
        loginName: { type: 'string' },
        displayName: { type: 'string' },
        role: { type: 'string', enum: ['staff', 'super_admin'] },
        disabled: { type: 'boolean' },
      },
      additionalProperties: false,
    },
    async run(args, { client, dryRun }) {
      const path = `admin/users/${encodeURIComponent(args.userId)}`;
      const { userId: _drop, ...body } = args;
      if (dryRun) return dryRunPreview('team.user-update', { method: 'PATCH', path: `/api/v1/${path}`, body });
      return client.request(path, { method: 'PATCH', headers: { 'Idempotency-Key': newIdempotencyKey() }, body });
    },
  },
  {
    name: 'team.user-handover',
    group: 'team',
    description: '交接成员名下业务资料并重置原账号（超级管理员）',
    readOnly: false,
    contracts: [{ method: 'POST', path: '/admin/users/handover', source: 'api' }],
    inputSchema: {
      type: 'object',
      required: ['fromAccountId', 'toAccountId', 'expectedVersion'],
      properties: {
        fromAccountId: { type: 'string' },
        toAccountId: { type: 'string' },
        expectedVersion: { type: 'integer', minimum: 1 },
      },
      additionalProperties: false,
    },
    async run(args, { client, dryRun }) {
      const body = { fromAccountId: args.fromAccountId, toAccountId: args.toAccountId, expectedVersion: args.expectedVersion };
      if (dryRun) return dryRunPreview('team.user-handover', { method: 'POST', path: '/api/v1/admin/users/handover', body });
      return client.request('admin/users/handover', { method: 'POST', headers: { 'Idempotency-Key': newIdempotencyKey() }, body });
    },
  },
  {
    name: 'team.review-owners',
    group: 'team',
    description: '列出超级管理员可审阅的团队成员账号名单（按人统计客户数请用 team.review-company-customers --view counts）',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/admin/customer-review/owners', source: 'api' }],
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run(_args, { client }) {
      return client.request('admin/customer-review/owners', { method: 'GET', coalesce: false });
    },
  },
  {
    name: 'team.review-company-customers',
    group: 'team',
    description: '查看全公司客户分布（view=map+after）、按成员客户数量（view=counts）或分页明细（超级管理员）',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/admin/customer-review/company/customers', source: 'api' }],
    inputSchema: {
      type: 'object',
      properties: {
        view: { type: 'string', enum: ['counts', 'map'], description: '留空返回分页列表' },
        after: { type: 'string', description: 'view=map 游标' },
        query: { type: 'string' },
        priority: { type: 'string', enum: ['urgent', 'attention', 'relaxed', 'completed'] },
        page: { type: 'integer', minimum: 1 },
        pageSize: { type: 'integer', minimum: 1, maximum: 100 },
      },
      additionalProperties: false,
    },
    async run(args, { client }) {
      return client.request(`admin/customer-review/company/customers${qs(args)}`, { method: 'GET', coalesce: false });
    },
  },
  {
    name: 'team.review-customers',
    group: 'team',
    description: '按指定负责人分页检索团队客户清单（超级管理员）',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/admin/customer-review/customers', source: 'api' }],
    inputSchema: {
      type: 'object',
      required: ['ownerAccountId'],
      properties: {
        ownerAccountId: { type: 'string', description: '负责人账号 UUID' },
        query: { type: 'string' },
        priority: { type: 'string', enum: ['urgent', 'attention', 'relaxed', 'completed'] },
        page: { type: 'integer', minimum: 1 },
        pageSize: { type: 'integer', minimum: 1, maximum: 100 },
      },
      additionalProperties: false,
    },
    async run(args, { client }) {
      return client.request(`admin/customer-review/customers${qs(args)}`, { method: 'GET', coalesce: false });
    },
  },
  {
    name: 'team.review-customer-get',
    group: 'team',
    description: '查看团队审核视角下的单个客户详情（超级管理员，必填 ownerAccountId）',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/admin/customer-review/customers/:customerId', source: 'api' }],
    inputSchema: {
      type: 'object',
      required: ['customerId', 'ownerAccountId'],
      properties: {
        customerId: { type: 'string' },
        ownerAccountId: { type: 'string', description: '该客户所属负责人账号 UUID' },
      },
      additionalProperties: false,
    },
    async run(args, { client }) {
      const q = qs({ ownerAccountId: args.ownerAccountId });
      return client.request(`admin/customer-review/customers/${encodeURIComponent(args.customerId)}${q}`, { method: 'GET', coalesce: false });
    },
  },
  {
    name: 'team.audit',
    group: 'team',
    description: '游标分页读取操作审计日志（管理员全公司，普通成员仅本人；续页传上次返回的 nextCursor 到 after）',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/fusion/audit', source: 'fusion' }],
    inputSchema: {
      type: 'object',
      properties: {
        after: { type: ['integer', 'string'], description: '游标（上页返回的 nextCursor）' },
        dateFrom: { type: 'string', description: '起始日期 YYYY-MM-DD' },
        dateTo: { type: 'string', description: '结束日期 YYYY-MM-DD' },
        action: { type: 'string', description: '动作类型筛选' },
        order: { type: 'string', enum: ['asc', 'desc'] },
        limit: { type: 'integer', minimum: 1, maximum: 500 },
      },
      additionalProperties: false,
    },
    async run(args, { client }) {
      return client.request(`fusion/audit${qs(args)}`, { method: 'GET', coalesce: false });
    },
  },
];
