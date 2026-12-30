import { qs } from './auth.mjs';

export const workbenchCommands = [
  {
    name: 'workbench.dashboard',
    group: 'workbench',
    description: '获取工作台全局总览（最近 7 天及累计签约、回款、发信统计、国家分布与跟进提醒）',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/fusion/dashboard', source: 'fusion' }],
    inputSchema: {
      type: 'object',
      properties: {
        accountId: { type: 'string', description: '可选成员账号 UUID（管理员）' },
        customerId: { type: 'string', description: '可选客户 UUID' },
        cashCurrencies: { type: 'string', description: '可选账款币种列表，逗号分隔三位码，如 USD,CNY' },
      },
      additionalProperties: false,
    },
    async run(args, { client }) {
      return client.request(`fusion/dashboard${qs(args)}`, { method: 'GET', coalesce: false });
    },
  },
  {
    name: 'workbench.catalog-insights',
    group: 'workbench',
    description: '获取产品类目成交与国家分布洞察（USD 已确认订单）',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/fusion/dashboard?view=catalog', source: 'fusion' }],
    inputSchema: {
      type: 'object',
      properties: {
        accountId: { type: 'string' },
        customerId: { type: 'string' },
      },
      additionalProperties: false,
    },
    async run(args, { client }) {
      return client.request(`fusion/dashboard${qs({ ...args, view: 'catalog' })}`, { method: 'GET', coalesce: false });
    },
  },
  {
    name: 'workbench.map-customers',
    group: 'workbench',
    description: '按国家筛选工作台地图客户列表或查看单个客户地图详情',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/fusion/dashboard/customers', source: 'fusion' }],
    inputSchema: {
      type: 'object',
      properties: {
        country: { type: 'string', description: '3 位 ISO 3166-1 数字国家码（如 840、276）或 other/known/unknown/unverified' },
        customerId: { type: 'string', description: '可选客户 UUID' },
        offset: { type: 'integer', minimum: 0 },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        accountId: { type: 'string' },
      },
      additionalProperties: false,
    },
    async run(args, { client }) {
      return client.request(`fusion/dashboard/customers${qs(args)}`, { method: 'GET', coalesce: false });
    },
  },
  {
    name: 'workbench.followups-due',
    group: 'workbench',
    description: '查看 3/14/30 天未跟进提醒客户明细',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/fusion/dashboard/details', source: 'fusion' }],
    inputSchema: {
      type: 'object',
      required: ['metric'],
      properties: {
        metric: { type: 'string', enum: ['followup-day3', 'followup-day14', 'followup-day30'] },
        offset: { type: 'integer', minimum: 0 },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        accountId: { type: 'string' },
      },
      additionalProperties: false,
    },
    async run(args, { client }) {
      return client.request(`fusion/dashboard/details${qs(args)}`, { method: 'GET', coalesce: false });
    },
  },
  {
    name: 'workbench.orders-summary',
    group: 'workbench',
    description: '获取工作台订单与收款概况汇总',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/fusion/orders/summary', source: 'fusion' }],
    inputSchema: {
      type: 'object',
      properties: {
        accountId: { type: 'string' },
        customerId: { type: 'string' },
        cashCurrencies: { type: 'string', description: '可选账款币种列表，逗号分隔三位码' },
      },
      additionalProperties: false,
    },
    async run(args, { client }) {
      return client.request(`fusion/orders/summary${qs(args)}`, { method: 'GET', coalesce: false });
    },
  },
];
