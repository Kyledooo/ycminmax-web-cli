import { qs } from './auth.mjs';

const FINANCE_METRICS = [
  'po-recent', 'po-all',
  'receipts-recent', 'receipts-all',
  'tail', 'tail-orders', 'tail-due7', 'tail-overdue',
  'pending-start',
  'started-all', 'started-recent',
  'shipped-all', 'shipped-recent',
  'delivered-all', 'delivered-recent',
  'rated-all', 'rated-recent',
  'production', 'transit', 'rating-rate', 'unrated-delivered',
  'followup-day3', 'followup-day14', 'followup-day30',
];

export const financeCommands = [
  {
    name: 'finance.summary',
    group: 'finance',
    description: '获取经营分析总览（按币种查看签约、回款与履约指标）',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/fusion/dashboard', source: 'fusion' }],
    inputSchema: {
      type: 'object',
      properties: {
        accountId: { type: 'string' },
        customerId: { type: 'string' },
        cashCurrencies: { type: 'string', description: '可选账款币种列表，逗号分隔三位码，如 USD,EUR' },
      },
      additionalProperties: false,
    },
    async run(args, { client }) {
      return client.request(`fusion/dashboard${qs(args)}`, { method: 'GET', coalesce: false });
    },
  },
  {
    name: 'finance.details',
    group: 'finance',
    description: '追溯经营分析指标对应的订单/收款/应收明细',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/fusion/dashboard/details', source: 'fusion' }],
    inputSchema: {
      type: 'object',
      required: ['metric'],
      properties: {
        metric: { type: 'string', enum: FINANCE_METRICS },
        currency: { type: 'string', description: '三位币种码，如 USD' },
        cashCurrencies: { type: 'string', description: '逗号分隔三位币种码' },
        customerId: { type: 'string' },
        accountId: { type: 'string' },
        offset: { type: 'integer', minimum: 0 },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
      },
      additionalProperties: false,
    },
    async run(args, { client }) {
      return client.request(`fusion/dashboard/details${qs(args)}`, { method: 'GET', coalesce: false });
    },
  },
  {
    name: 'finance.orders-summary',
    group: 'finance',
    description: '获取按币种和状态拆分的订单财务汇总',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/fusion/orders/summary', source: 'fusion' }],
    inputSchema: {
      type: 'object',
      properties: {
        accountId: { type: 'string' },
        customerId: { type: 'string' },
        cashCurrencies: { type: 'string', description: '逗号分隔三位币种码' },
      },
      additionalProperties: false,
    },
    async run(args, { client }) {
      return client.request(`fusion/orders/summary${qs(args)}`, { method: 'GET', coalesce: false });
    },
  },
];
