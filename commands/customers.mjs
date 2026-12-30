import { CliError, dryRunPreview, newIdempotencyKey } from '../core/guards.mjs';
import { downloadCustomerAttachment, uploadCustomerAttachment } from '../core/files.mjs';
import { qs } from './auth.mjs';

export const customerCommands = [
  {
    name: 'customers.list',
    group: 'customers',
    description: '分页查询客户列表（query 按公司名匹配，支持类目与范围筛选）',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/fusion/customers', source: 'fusion' }],
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '公司名称关键词' },
        view: { type: 'string', description: '可选视图（如 options）' },
        scope: { type: 'string', enum: ['mine', 'public'], description: '归属范围' },
        categoryId: { type: 'string', description: '产品类目 UUID' },
        accountId: { type: 'string', description: '可选成员账号 UUID' },
        offset: { type: 'integer', minimum: 0 },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
      },
      additionalProperties: false,
    },
    async run(args, { client }) {
      return client.request(`fusion/customers${qs(args)}`, { method: 'GET', coalesce: false });
    },
  },
  {
    name: 'customers.mine',
    group: 'customers',
    description: '读取本人名下完整客户工作区（含联系人、跟进与附件索引）',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/customers/mine/workspace', source: 'api' }],
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run(_args, { client }) {
      return client.request('customers/mine/workspace', { method: 'GET', coalesce: false });
    },
  },
  {
    name: 'customers.get',
    group: 'customers',
    description: '查询单个客户完整档案与联系人列表',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/fusion/customers/:id', source: 'fusion' }],
    inputSchema: {
      type: 'object',
      required: ['customerId'],
      properties: {
        customerId: { type: 'string', description: '客户 UUID' },
        accountId: { type: 'string', description: '可选成员账号 UUID' },
      },
      additionalProperties: false,
    },
    async run(args, { client }) {
      const q = qs({ accountId: args.accountId });
      return client.request(`fusion/customers/${encodeURIComponent(args.customerId)}${q}`, { method: 'GET', coalesce: false });
    },
  },
  {
    name: 'customers.access',
    group: 'customers',
    description: '查看当前账号对指定客户的操作权限（领取/编辑/移交）',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/customers/:customerId/access', source: 'api' }],
    inputSchema: {
      type: 'object',
      required: ['customerId'],
      properties: { customerId: { type: 'string' } },
      additionalProperties: false,
    },
    async run(args, { client }) {
      return client.request(`customers/${encodeURIComponent(args.customerId)}/access`, { method: 'GET', coalesce: false });
    },
  },
  {
    name: 'customers.resources',
    group: 'customers',
    description: '分页查询公海客户资源列表（每页 20 条，1-based page）',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/customer-resources', source: 'api' }],
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '搜索关键词' },
        productId: { type: 'string', description: '产品类目 UUID' },
        view: { type: 'string', enum: ['public', 'returned'], description: '公海或退回池' },
        priority: { type: 'string' },
        rating: { type: 'integer', minimum: 0, maximum: 5 },
        category: { type: 'string', description: '获客工具分类' },
        toolId: { type: 'string', description: '获客渠道 ID' },
        page: { type: 'integer', minimum: 1 },
      },
      additionalProperties: false,
    },
    async run(args, { client }) {
      return client.request(`customer-resources${qs(args)}`, { method: 'GET', coalesce: false });
    },
  },
  {
    name: 'customers.acquisition-meta',
    group: 'customers',
    description: '读取获客渠道配置（新增公海客户前获取 toolId）',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/fusion/acquisition/meta', source: 'fusion' }],
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run(_args, { client }) {
      return client.request('fusion/acquisition/meta', { method: 'GET', coalesce: false });
    },
  },
  {
    name: 'customers.create-resource',
    group: 'customers',
    description: '新增公海客户资源',
    readOnly: false,
    contracts: [{ method: 'POST', path: '/customer-resources', source: 'api' }],
    inputSchema: {
      type: 'object',
      required: ['companyName', 'mapId', 'countryCode', 'toolId', 'acquiredAt'],
      properties: {
        companyName: { type: 'string' },
        mapId: { type: 'string', description: '产品类目 UUID' },
        countryCode: { type: 'string', description: '两位大写国家代码，如 US/DE' },
        toolId: { type: 'string', description: '获客渠道 ID' },
        acquiredAt: { type: 'string', description: '获客日期 YYYY-MM-DD' },
        website: { type: 'string' },
        contactName: { type: 'string' },
        email: { type: 'string' },
        phone: { type: 'string' },
        purchaseDemand: { type: 'string' },
        account: { type: 'string' },
        model: { type: 'string' },
        batchId: { type: 'string' },
      },
      additionalProperties: false,
    },
    async run(args, { client, dryRun }) {
      const idempotencyKey = newIdempotencyKey();
      const body = {
        companyName: args.companyName,
        mapId: args.mapId,
        countryCode: args.countryCode,
        website: args.website || '',
        contactName: args.contactName || '',
        email: args.email || '',
        phone: args.phone || '',
        ...(args.purchaseDemand ? { purchaseDemand: args.purchaseDemand } : {}),
        acquisition: {
          toolId: args.toolId,
          acquiredAt: args.acquiredAt,
          account: args.account || '',
          model: args.model || '',
          way: '手动新增',
          batchId: args.batchId || idempotencyKey,
        },
      };
      if (dryRun) return dryRunPreview('customers.create-resource', { method: 'POST', path: '/api/v1/customer-resources', body });
      return client.request('customer-resources', {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body,
      });
    },
  },
  {
    name: 'customers.claim',
    group: 'customers',
    description: '从公海领取客户至本人名下',
    readOnly: false,
    contracts: [{ method: 'POST', path: '/ownership/:customerId/claim-into-my-customers', source: 'api' }],
    inputSchema: {
      type: 'object',
      required: ['customerId', 'expectedVersion'],
      properties: {
        customerId: { type: 'string' },
        expectedVersion: { type: 'integer', minimum: 1 },
      },
      additionalProperties: false,
    },
    async run(args, { client, dryRun }) {
      const path = `ownership/${encodeURIComponent(args.customerId)}/claim-into-my-customers`;
      const body = { expectedVersion: args.expectedVersion };
      if (dryRun) return dryRunPreview('customers.claim', { method: 'POST', path: `/api/v1/${path}`, body });
      return client.request(path, {
        method: 'POST',
        headers: { 'Idempotency-Key': newIdempotencyKey() },
        body,
      });
    },
  },
  {
    name: 'customers.transfer',
    group: 'customers',
    description: '移交客户归属（传 toUserId）或管理员退回公海（显式传 releaseToPublic: true）',
    readOnly: false,
    contracts: [
      { method: 'POST', path: '/ownership/:customerId/transfer', source: 'api' },
      { method: 'POST', path: '/admin/customers/:customerId/assignment', source: 'api' },
    ],
    inputSchema: {
      type: 'object',
      required: ['customerId', 'expectedVersion'],
      properties: {
        customerId: { type: 'string' },
        toUserId: { type: 'string', description: '接收人 UUID（与 releaseToPublic 二选一）' },
        releaseToPublic: { type: 'boolean', description: '超级管理员显式退回公海' },
        expectedVersion: { type: 'integer', minimum: 1 },
        reason: { type: 'string' },
        asAdmin: { type: 'boolean', description: '管理员使用 /admin/customers/:id/assignment' },
      },
      additionalProperties: false,
    },
    async run(args, { client, dryRun }) {
      const release = args.releaseToPublic === true;
      if (release && args.toUserId) {
        throw new CliError('VALIDATION_ERROR', 'toUserId 与 releaseToPublic 不能同时设置');
      }
      if (!release && !args.toUserId) {
        throw new CliError('VALIDATION_ERROR', '请提供 toUserId，或显式设置 releaseToPublic: true 退回公海');
      }
      const useAdmin = Boolean(args.asAdmin || release);
      const path = useAdmin
        ? `admin/customers/${encodeURIComponent(args.customerId)}/assignment`
        : `ownership/${encodeURIComponent(args.customerId)}/transfer`;
      const body = {
        toUserId: release ? null : args.toUserId,
        expectedVersion: args.expectedVersion,
        ...(args.reason ? { reason: args.reason } : {}),
      };
      if (dryRun) return dryRunPreview('customers.transfer', { method: 'POST', path: `/api/v1/${path}`, body });
      return client.request(path, {
        method: 'POST',
        headers: { 'Idempotency-Key': newIdempotencyKey() },
        body,
      });
    },
  },
  {
    name: 'customers.update-profile',
    group: 'customers',
    description: '更新公司档案资料或联系人列表（按 expectedVersion 乐观锁）',
    readOnly: false,
    contracts: [{ method: 'PATCH', path: '/customers/:customerId/profile', source: 'api' }],
    inputSchema: {
      type: 'object',
      required: ['customerId', 'expectedVersion', 'profile'],
      properties: {
        customerId: { type: 'string' },
        expectedVersion: { type: 'integer', minimum: 1 },
        profile: { type: 'object', description: '与网页版一致的 profile 补丁对象（name/website/address/country/contacts/data）' },
      },
      additionalProperties: false,
    },
    async run(args, { client, dryRun }) {
      const path = `customers/${encodeURIComponent(args.customerId)}/profile`;
      const body = { expectedVersion: args.expectedVersion, profile: args.profile };
      if (dryRun) return dryRunPreview('customers.update-profile', { method: 'PATCH', path: `/api/v1/${path}`, body });
      return client.request(path, {
        method: 'PATCH',
        headers: { 'Idempotency-Key': newIdempotencyKey() },
        body,
      });
    },
  },
  {
    name: 'customers.followup-save',
    group: 'customers',
    description: '保存客户跟进记录工作区（需传客户档案 expectedVersion）',
    readOnly: false,
    contracts: [{ method: 'PUT', path: '/followups/workspace/:customerReferenceId', source: 'api' }],
    inputSchema: {
      type: 'object',
      required: ['customerId', 'expectedVersion', 'followups'],
      properties: {
        customerId: { type: 'string' },
        expectedVersion: { type: 'integer', minimum: 1, description: '客户档案当前版本号' },
        followups: { type: 'array', items: { type: 'object' }, description: '完整 followups 数组' },
      },
      additionalProperties: false,
    },
    async run(args, { client, dryRun }) {
      const path = `followups/workspace/${encodeURIComponent(args.customerId)}`;
      const body = { expectedVersion: args.expectedVersion, followups: args.followups };
      if (dryRun) return dryRunPreview('customers.followup-save', { method: 'PUT', path: `/api/v1/${path}`, body });
      return client.request(path, {
        method: 'PUT',
        headers: { 'Idempotency-Key': newIdempotencyKey() },
        body,
      });
    },
  },
  {
    name: 'customers.followup-priority',
    group: 'customers',
    description: '修改单条跟进记录优先级（需传 customerId 与 customerExpectedVersion）',
    readOnly: false,
    contracts: [{ method: 'PATCH', path: '/followups/:id/priority', source: 'api' }],
    inputSchema: {
      type: 'object',
      required: ['followupId', 'customerId', 'priority', 'expectedVersion', 'customerExpectedVersion'],
      properties: {
        followupId: { type: 'string' },
        customerId: { type: 'string', description: '所属客户 UUID' },
        priority: { type: 'string', enum: ['urgent', 'attention', 'relaxed', 'completed'] },
        expectedVersion: { type: 'integer', minimum: 1, description: '跟进记录当前版本号' },
        customerExpectedVersion: { type: 'integer', minimum: 1, description: '所属客户档案当前版本号' },
      },
      additionalProperties: false,
    },
    async run(args, { client, dryRun }) {
      const path = `followups/${encodeURIComponent(args.followupId)}/priority`;
      const body = {
        customerId: args.customerId,
        priority: args.priority,
        expectedVersion: args.expectedVersion,
        customerExpectedVersion: args.customerExpectedVersion,
      };
      if (dryRun) return dryRunPreview('customers.followup-priority', { method: 'PATCH', path: `/api/v1/${path}`, body });
      return client.request(path, {
        method: 'PATCH',
        headers: { 'Idempotency-Key': newIdempotencyKey() },
        body,
      });
    },
  },
  {
    name: 'customers.file-upload',
    group: 'customers',
    description: '上传本地文件并关联到客户附件（--file）',
    readOnly: false,
    contracts: [
      { method: 'POST', path: '/files/upload-requests', source: 'api' },
      { method: 'POST', path: '/files/:id/complete', source: 'api' },
      { method: 'POST', path: '/files/customer-attachments/upload-workflow', source: 'api' },
    ],
    inputSchema: {
      type: 'object',
      required: ['customerId', 'file'],
      properties: {
        customerId: { type: 'string' },
        file: { type: 'string', description: '本地文件路径' },
      },
      additionalProperties: false,
    },
    async run(args, { client, dryRun }) {
      if (!args.file) throw new CliError('VALIDATION_ERROR', '缺少 file 本地路径');
      if (dryRun) return dryRunPreview('customers.file-upload', { customerId: args.customerId, file: args.file });
      return uploadCustomerAttachment(client, args.customerId, args.file);
    },
  },
  {
    name: 'customers.file-download',
    group: 'customers',
    description: '下载客户附件到本地路径并校验 SHA-256（--out）',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/files/:id/download', source: 'api' }],
    inputSchema: {
      type: 'object',
      required: ['fileId', 'out'],
      properties: {
        fileId: { type: 'string' },
        out: { type: 'string', description: '本地保存路径' },
      },
      additionalProperties: false,
    },
    async run(args, { client }) {
      return downloadCustomerAttachment(client, args.fileId, args.out);
    },
  },
];
