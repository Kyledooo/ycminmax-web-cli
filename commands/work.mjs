import { dryRunPreview, newIdempotencyKey } from '../core/guards.mjs';
import { qs } from './auth.mjs';

export const workCommands = [
  {
    name: 'work.state',
    group: 'work',
    description: '读取工作进度任务列表',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/api/v1/team-work/', source: 'operations' }],
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run(_args, { client }) {
      return client.request('team-work/state', { method: 'GET', coalesce: false });
    },
  },
  {
    name: 'work.save',
    group: 'work',
    description: '新建或更新工作进度任务、负责人与步骤完成状态',
    readOnly: false,
    contracts: [{ method: 'PUT', path: '/api/v1/team-work/', source: 'operations' }],
    inputSchema: {
      type: 'object',
      required: ['ownerId', 'text', 'children', 'date', 'done', 'closed', 'revision'],
      properties: {
        id: { type: 'string', description: '任务 ID（新建可省略自动生成）' },
        ownerId: { type: 'string' },
        companyId: { type: 'string' },
        text: { type: 'string', maxLength: 80 },
        children: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 200 },
        date: { type: 'string', description: 'YYYY-MM-DD' },
        done: { type: 'array', items: { type: 'integer', minimum: 0 } },
        closed: { type: 'boolean' },
        revision: { type: 'integer', minimum: 0 },
      },
      additionalProperties: false,
    },
    async run(args, { client, dryRun }) {
      const id = args.id || newIdempotencyKey();
      const path = `team-work/items/${encodeURIComponent(id)}`;
      const body = {
        id,
        ownerId: args.ownerId,
        companyId: args.companyId || '',
        text: args.text,
        children: args.children,
        date: args.date,
        done: args.done,
        closed: args.closed,
        revision: args.revision,
      };
      if (dryRun) return dryRunPreview('work.save', { method: 'PUT', path: `/api/v1/${path}`, body });
      return client.request(path, { method: 'PUT', body });
    },
  },
  {
    name: 'work.desktop-tree',
    group: 'work',
    description: '只读查看云端工作树结构',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/api/v1/team-work/', source: 'operations' }],
    inputSchema: {
      type: 'object',
      properties: { ownerAccountId: { type: 'string' } },
      additionalProperties: false,
    },
    async run(args, { client }) {
      return client.request(`team-work/desktop${qs(args)}`, { method: 'GET', coalesce: false });
    },
  },
];
