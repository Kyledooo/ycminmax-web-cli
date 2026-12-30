import { assertOrderWritable, dryRunPreview, newIdempotencyKey, pilotLinksForOrder } from '../core/guards.mjs';
import { qs } from './auth.mjs';

const CURRENCIES = ['USD', 'EUR', 'GBP', 'CNY', 'JPY', 'AUD', 'CAD', 'AED', 'KRW', 'KWD', 'BHD', 'OMR'];

const MANUAL_OPS = [
  {
    name: 'orders.manual-edit',
    op: 'edit',
    desc: '编辑手工订单号、明细与备注',
    required: ['lines'],
    properties: {
      number: { type: 'string', description: '可选合同/订单号（留空则省略）' },
      lines: { type: 'array', items: { type: 'object' }, minItems: 1, description: '明细行 [{ id?, categoryId, quantity, name, unitPriceMinor }]' },
      note: { type: 'string', description: '备注（默认空串）' },
    },
    buildBody: (args) => ({
      ...(args.number ? { number: args.number } : {}),
      lines: args.lines,
      note: args.note ?? '',
    }),
  },
  {
    name: 'orders.manual-note',
    op: 'note',
    desc: '修改手工订单备注',
    required: ['note'],
    properties: { note: { type: 'string' } },
    buildBody: (args) => ({ note: args.note }),
  },
  {
    name: 'orders.manual-confirm',
    op: 'confirm',
    desc: '确认手工订单',
    required: ['confirmedAt'],
    properties: { confirmedAt: { type: 'string', description: '确认日期 YYYY-MM-DD' } },
    buildBody: (args) => ({ confirmedAt: args.confirmedAt }),
  },
  {
    name: 'orders.manual-start',
    op: 'start',
    desc: '标记手工订单开始生产',
    required: ['startedAt'],
    properties: { startedAt: { type: 'string', description: '开工日期 YYYY-MM-DD' } },
    buildBody: (args) => ({ startedAt: args.startedAt }),
  },
  {
    name: 'orders.manual-plan',
    op: 'plan',
    desc: '新增手工订单应收计划',
    required: ['kind', 'amountMinor', 'dueDate'],
    properties: {
      kind: { type: 'string', enum: ['deposit', 'progress', 'balance'] },
      amountMinor: { type: 'integer', minimum: 1 },
      dueDate: { type: 'string', description: '到期日期 YYYY-MM-DD' },
      note: { type: 'string' },
    },
    buildBody: (args) => ({ kind: args.kind, amountMinor: args.amountMinor, dueDate: args.dueDate, note: args.note ?? '' }),
  },
  {
    name: 'orders.manual-adjust',
    op: 'adjust',
    desc: '调整手工订单应收计划',
    required: ['receivableId', 'amountMinor', 'dueDate', 'reason'],
    properties: {
      receivableId: { type: 'string' },
      amountMinor: { type: 'integer', minimum: 0 },
      dueDate: { type: 'string', description: 'YYYY-MM-DD' },
      reason: { type: 'string' },
    },
    buildBody: (args) => ({ receivableId: args.receivableId, amountMinor: args.amountMinor, dueDate: args.dueDate, reason: args.reason }),
  },
  {
    name: 'orders.manual-pay',
    op: 'pay',
    desc: '登记手工订单收款',
    required: ['amountMinor', 'paidAt', 'stage'],
    properties: {
      amountMinor: { type: 'integer', minimum: 1 },
      paidAt: { type: 'string', description: '收款日期 YYYY-MM-DD' },
      stage: { type: 'string', enum: ['ADVANCE', 'FINAL', 'FULL'] },
      receivableId: { type: 'string' },
      note: { type: 'string' },
    },
    buildBody: (args) => ({
      amountMinor: args.amountMinor,
      paidAt: args.paidAt,
      stage: args.stage,
      ...(args.receivableId ? { receivableId: args.receivableId } : {}),
      note: args.note ?? '',
    }),
  },
  {
    name: 'orders.manual-refund',
    op: 'refund',
    desc: '登记手工订单退款',
    required: ['paymentId', 'amountMinor', 'refundedAt', 'note'],
    properties: {
      paymentId: { type: 'string' },
      amountMinor: { type: 'integer', minimum: 1 },
      refundedAt: { type: 'string', description: '退款日期 YYYY-MM-DD' },
      note: { type: 'string', description: '必填退款说明' },
    },
    buildBody: (args) => ({ paymentId: args.paymentId, amountMinor: args.amountMinor, refundedAt: args.refundedAt, note: args.note }),
  },
  {
    name: 'orders.manual-rate',
    op: 'rate',
    desc: '对手工订单评分（0-5，步长 0.5）',
    required: ['rating'],
    properties: {
      rating: { type: 'number', minimum: 0, maximum: 5 },
      note: { type: 'string' },
    },
    buildBody: (args) => ({ rating: args.rating, note: args.note ?? '' }),
  },
  {
    name: 'orders.manual-ship',
    op: 'ship',
    desc: '登记手工订单发货',
    required: ['shippedAt', 'lines'],
    properties: {
      shippedAt: { type: 'string', description: '发货日期 YYYY-MM-DD' },
      trackingNo: { type: 'string' },
      lines: { type: 'array', items: { type: 'object' }, minItems: 1, description: '发货行 [{ lineId, quantity }]' },
      note: { type: 'string' },
    },
    buildBody: (args) => ({ shippedAt: args.shippedAt, trackingNo: args.trackingNo ?? '', lines: args.lines, note: args.note ?? '' }),
  },
  {
    name: 'orders.manual-deliver',
    op: 'deliver',
    desc: '登记手工订单签收',
    required: ['deliveredAt', 'shipmentId', 'lines'],
    properties: {
      deliveredAt: { type: 'string', description: '签收日期 YYYY-MM-DD' },
      shipmentId: { type: 'string' },
      lines: { type: 'array', items: { type: 'object' }, minItems: 1, description: '签收行 [{ lineId, quantity }]' },
      note: { type: 'string' },
    },
    buildBody: (args) => ({ deliveredAt: args.deliveredAt, shipmentId: args.shipmentId, lines: args.lines, note: args.note ?? '' }),
  },
  {
    name: 'orders.manual-cancel',
    op: 'cancel',
    desc: '取消手工订单未发数量',
    required: ['reason'],
    properties: { reason: { type: 'string', description: '必填取消原因' } },
    buildBody: (args) => ({ reason: args.reason }),
  },
];

export const orderCommands = [
  {
    name: 'orders.list',
    group: 'orders',
    description: '查询订单台账（含手工订单和云制造只读同步订单）',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/fusion/orders', source: 'fusion' }],
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        currency: { type: 'string', enum: CURRENCIES },
        fulfillment: { type: 'string', description: '履约状态筛选' },
        cash: { type: 'string', description: '账款状态筛选' },
        customerId: { type: 'string' },
        accountId: { type: 'string' },
        sort: { type: 'string', enum: ['updated-desc', 'confirmed-desc', 'due-asc', 'number-asc'] },
        includeSummary: { type: 'string', enum: ['0', '1'] },
        offset: { type: 'integer', minimum: 0 },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
      },
      additionalProperties: false,
    },
    async run(args, { client }) {
      return client.request(`fusion/orders${qs(args)}`, { method: 'GET', coalesce: false });
    },
  },
  {
    name: 'orders.get',
    group: 'orders',
    description: '查看订单详情及全部分栏（含云制造只读分栏与手工订单明细列表，支持分页）',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/fusion/orders/:id', source: 'fusion' }],
    inputSchema: {
      type: 'object',
      required: ['orderId'],
      properties: {
        orderId: { type: 'string' },
        section: {
          type: 'string',
          enum: [
            'summary', 'lines',
            'source-payments', 'source-plans', 'source-production', 'source-dispatches', 'source-signoffs',
            'receivables', 'payments', 'refunds', 'shipments', 'deliveries', 'cancellations', 'history',
            'edit', 'payment', 'shipment', 'receivable', 'rating-history',
          ],
        },
        recordId: { type: 'string', description: 'section 为 payment/shipment/receivable 时必填' },
        offset: { type: 'integer', minimum: 0 },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        accountId: { type: 'string' },
      },
      additionalProperties: false,
    },
    async run(args, { client }) {
      const q = qs({ section: args.section, recordId: args.recordId, offset: args.offset, limit: args.limit, accountId: args.accountId });
      const data = await client.request(`fusion/orders/${encodeURIComponent(args.orderId)}${q}`, { method: 'GET', coalesce: false });
      const links = pilotLinksForOrder(data, client.config.pilotOrigin);
      return Object.keys(links).length ? { ...data, links } : data;
    },
  },
  {
    name: 'orders.summary',
    group: 'orders',
    description: '汇总订单金额与履约情况（可选按币种集合/客户/成员筛选）',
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
  {
    name: 'orders.manual-customers',
    group: 'orders',
    description: '检索手工建单可选客户列表',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/api/v1/manual-orders/customers', source: 'operations' }],
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string' }, offset: { type: 'integer', minimum: 0 } },
      additionalProperties: false,
    },
    async run(args, { client }) {
      return client.request(`manual-orders/customers${qs(args)}`, { method: 'GET', coalesce: false });
    },
  },
  {
    name: 'orders.manual-categories',
    group: 'orders',
    description: '获取手工建单可用产品类目',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/api/v1/manual-orders/categories', source: 'operations' }],
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run(_args, { client }) {
      return client.request('manual-orders/categories', { method: 'GET', coalesce: false });
    },
  },
  {
    name: 'orders.manual-preview',
    group: 'orders',
    description: '读取手工订单写操作前快照与版本号（云制造同步订单会被拒绝）',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/api/v1/manual-orders/', source: 'operations' }],
    inputSchema: {
      type: 'object',
      required: ['orderId', 'op'],
      properties: {
        orderId: { type: 'string' },
        op: { type: 'string', enum: MANUAL_OPS.map((m) => m.op) },
        recordId: { type: 'string' },
      },
      additionalProperties: false,
    },
    async run(args, { client }) {
      const q = qs({ recordId: args.recordId });
      return client.request(`manual-orders/${encodeURIComponent(args.orderId)}/${encodeURIComponent(args.op)}${q}`, { method: 'GET', coalesce: false });
    },
  },
  {
    name: 'orders.manual-create',
    group: 'orders',
    description: '创建手工订单',
    readOnly: false,
    contracts: [{ method: 'POST', path: '/api/v1/manual-orders/create', source: 'operations' }],
    inputSchema: {
      type: 'object',
      required: ['customerId', 'currency', 'lines'],
      properties: {
        customerId: { type: 'string' },
        currency: { type: 'string', enum: CURRENCIES },
        number: { type: 'string', description: '可选合同/订单号' },
        note: { type: 'string', description: '备注（默认空串）' },
        lines: { type: 'array', items: { type: 'object' }, minItems: 1, description: '明细行 [{ categoryId, quantity, name, unitPriceMinor }]' },
      },
      additionalProperties: false,
    },
    async run(args, { client, dryRun }) {
      const idempotencyKey = newIdempotencyKey();
      const body = {
        customerId: args.customerId,
        currency: args.currency,
        lines: args.lines,
        note: args.note ?? '',
        ...(args.number ? { number: args.number } : {}),
        idempotencyKey,
      };
      if (dryRun) return dryRunPreview('orders.manual-create', { method: 'POST', path: '/api/v1/manual-orders/create', body });
      return client.request('manual-orders/create', {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body,
      });
    },
  },
  ...MANUAL_OPS.map(({ name, op, desc, required, properties, buildBody }) => ({
    name,
    group: 'orders',
    description: `${desc}（硬性禁止修改云制造同步订单）`,
    readOnly: false,
    contracts: [{ method: 'POST', path: `/api/v1/manual-orders/:id/${op}`, source: 'operations' }],
    inputSchema: {
      type: 'object',
      required: ['orderId', 'expectedVersion', ...required],
      properties: {
        orderId: { type: 'string' },
        expectedVersion: { type: 'integer', minimum: 0 },
        ...properties,
      },
      additionalProperties: false,
    },
    async run(args, { client, dryRun }) {
      const path = `manual-orders/${encodeURIComponent(args.orderId)}/${op}`;
      const idempotencyKey = newIdempotencyKey();
      const body = { ...buildBody(args), expectedVersion: args.expectedVersion, idempotencyKey };
      if (dryRun) return dryRunPreview(name, { method: 'POST', path: `/api/v1/${path}`, body });
      const summary = await client.request(`fusion/orders/${encodeURIComponent(args.orderId)}?section=summary`, {
        method: 'GET',
        coalesce: false,
      });
      assertOrderWritable(summary, args.orderId);
      return client.request(path, {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body,
      });
    },
  })),
];
