import { CliError, dryRunPreview, newIdempotencyKey } from '../core/guards.mjs';
import { downloadDirect, readLocalFileMeta } from '../core/files.mjs';

export const productCommands = [
  {
    name: 'products.list',
    group: 'products',
    description: '列出产品类目及当前账号授权与客户数',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/fusion/categories', source: 'fusion' }],
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run(_args, { client }) {
      return client.request('fusion/categories', { method: 'GET', coalesce: false });
    },
  },
  {
    name: 'products.get',
    group: 'products',
    description: '查看指定产品类目详情、图片、资料与说明',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/fusion/categories/:id/profile', source: 'fusion' }],
    inputSchema: {
      type: 'object',
      required: ['categoryId'],
      properties: { categoryId: { type: 'string' } },
      additionalProperties: false,
    },
    async run(args, { client }) {
      return client.request(`fusion/categories/${encodeURIComponent(args.categoryId)}/profile`, { method: 'GET', coalesce: false });
    },
  },
  {
    name: 'products.delete-preview',
    group: 'products',
    description: '预览删除类目将影响的客户数、未完成任务和可转入目标类目',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/fusion/categories/:id/delete-preview', source: 'fusion' }],
    inputSchema: {
      type: 'object',
      required: ['categoryId'],
      properties: { categoryId: { type: 'string' } },
      additionalProperties: false,
    },
    async run(args, { client }) {
      return client.request(`fusion/categories/${encodeURIComponent(args.categoryId)}/delete-preview`, { method: 'GET', coalesce: false });
    },
  },
  {
    name: 'products.create',
    group: 'products',
    description: '新增产品类目并分配成员权限',
    readOnly: false,
    contracts: [{ method: 'POST', path: '/fusion/categories', source: 'fusion' }],
    inputSchema: {
      type: 'object',
      required: ['name'],
      properties: {
        name: { type: 'string' },
        allowedAccountIds: { type: 'array', items: { type: 'string' } },
      },
      additionalProperties: false,
    },
    async run(args, { client, dryRun }) {
      const idempotencyKey = newIdempotencyKey();
      const body = { name: args.name, allowedAccountIds: args.allowedAccountIds || [], expectedVersion: 0, idempotencyKey };
      if (dryRun) return dryRunPreview('products.create', { method: 'POST', path: '/api/v1/fusion/categories', body });
      return client.request('fusion/categories', { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, body });
    },
  },
  {
    name: 'products.update',
    group: 'products',
    description: '更新产品类目名称、授权成员或毛利率（未传 allowedAccountIds 时保留原授权）',
    readOnly: false,
    contracts: [{ method: 'PATCH', path: '/fusion/categories/:id', source: 'fusion' }],
    inputSchema: {
      type: 'object',
      required: ['categoryId', 'expectedVersion'],
      properties: {
        categoryId: { type: 'string' },
        name: { type: 'string', description: '可选：新类目名称（未传则保持不变）' },
        allowedAccountIds: { type: 'array', items: { type: 'string' }, description: '可选：完整授权成员列表（未传则保持原授权）' },
        grossMarginBps: { type: ['integer', 'null'], description: '可选：毛利率（基点，如 2500=25%）' },
        expectedVersion: { type: 'integer', minimum: 1 },
      },
      additionalProperties: false,
    },
    async run(args, { client, dryRun }) {
      if (args.name === undefined && args.allowedAccountIds === undefined && args.grossMarginBps === undefined) {
        throw new CliError('VALIDATION_ERROR', '至少提供 name、allowedAccountIds 或 grossMarginBps 之一');
      }
      const idempotencyKey = newIdempotencyKey();
      const path = `fusion/categories/${encodeURIComponent(args.categoryId)}`;
      const body = {
        expectedVersion: args.expectedVersion,
        ...(args.name !== undefined ? { name: args.name } : {}),
        ...(args.allowedAccountIds !== undefined ? { allowedAccountIds: args.allowedAccountIds } : {}),
        ...(args.grossMarginBps !== undefined ? { grossMarginBps: args.grossMarginBps } : {}),
        idempotencyKey,
      };
      if (dryRun) return dryRunPreview('products.update', { method: 'PATCH', path: `/api/v1/${path}`, body });
      return client.request(path, { method: 'PATCH', headers: { 'Idempotency-Key': idempotencyKey }, body });
    },
  },
  {
    name: 'products.delete',
    group: 'products',
    description: '删除产品类目（必要时迁移名下客户到目标类目）',
    readOnly: false,
    contracts: [{ method: 'DELETE', path: '/fusion/categories/:id', source: 'fusion' }],
    inputSchema: {
      type: 'object',
      required: ['categoryId', 'expectedVersion', 'customerRevision'],
      properties: {
        categoryId: { type: 'string' },
        expectedVersion: { type: 'integer', minimum: 1 },
        customerRevision: { type: ['integer', 'string'] },
        targetCategoryId: { type: 'string' },
        expectedTargetVersion: { type: 'integer', minimum: 1 },
      },
      additionalProperties: false,
    },
    async run(args, { client, dryRun }) {
      const idempotencyKey = newIdempotencyKey();
      const path = `fusion/categories/${encodeURIComponent(args.categoryId)}`;
      const body = {
        expectedVersion: args.expectedVersion,
        customerRevision: args.customerRevision,
        ...(args.targetCategoryId ? { targetCategoryId: args.targetCategoryId } : {}),
        ...(args.expectedTargetVersion !== undefined ? { expectedTargetVersion: args.expectedTargetVersion } : {}),
        idempotencyKey,
      };
      if (dryRun) return dryRunPreview('products.delete', { method: 'DELETE', path: `/api/v1/${path}`, body });
      return client.request(path, { method: 'DELETE', headers: { 'Idempotency-Key': idempotencyKey }, body });
    },
  },
  {
    name: 'products.library-update',
    group: 'products',
    description: '更新产品类目分组、说明、图库与文档（省略任一字段时自动从服务端保留原值，防误清空）',
    readOnly: false,
    contracts: [{ method: 'PUT', path: '/fusion/categories/:id/library', source: 'fusion' }],
    inputSchema: {
      type: 'object',
      required: ['categoryId', 'expectedVersion', 'group'],
      properties: {
        categoryId: { type: 'string' },
        expectedVersion: { type: 'integer', minimum: 1 },
        group: { type: 'string', enum: ['intermediate', 'finished', 'other'] },
        summary: { type: 'string' },
        gallery: { type: 'array', items: { type: 'object' } },
        documents: { type: 'array', items: { type: 'object' } },
      },
      additionalProperties: false,
    },
    async run(args, { client, dryRun }) {
      const idempotencyKey = newIdempotencyKey();
      const path = `fusion/categories/${encodeURIComponent(args.categoryId)}/library`;
      let gallery = args.gallery;
      let documents = args.documents;
      let summary = args.summary;

      if (!dryRun && (gallery === undefined || documents === undefined || summary === undefined)) {
        const current = await client.request(`fusion/categories/${encodeURIComponent(args.categoryId)}/profile`, {
          method: 'GET',
          coalesce: false,
        });
        const cat = current?.category || current?.item || {};
        if (gallery === undefined) {
          gallery = (cat.gallery || []).map(({ fileId, thumbnailFileId }) => ({ fileId, thumbnailFileId }));
        }
        if (documents === undefined) {
          documents = (cat.documents || []).map(({ id }) => ({ id }));
        }
        if (summary === undefined) {
          summary = current?.profile?.summary ?? cat.profile?.summary ?? '';
        }
      }

      const body = {
        expectedVersion: args.expectedVersion,
        group: args.group,
        gallery: gallery || [],
        documents: documents || [],
        profile: { summary: summary || '' },
        idempotencyKey,
      };
      if (dryRun) return dryRunPreview('products.library-update', { method: 'PUT', path: `/api/v1/${path}`, body });
      return client.request(path, { method: 'PUT', headers: { 'Idempotency-Key': idempotencyKey }, body });
    },
  },
  {
    name: 'products.document-upload',
    group: 'products',
    description: '上传产品类目资料文档（<=8 MB base64 直传，--file）',
    readOnly: false,
    contracts: [{ method: 'POST', path: '/fusion/categories/:id/library-document', source: 'fusion' }],
    inputSchema: {
      type: 'object',
      required: ['categoryId', 'file'],
      properties: {
        categoryId: { type: 'string' },
        file: { type: 'string' },
      },
      additionalProperties: false,
    },
    async run(args, { client, dryRun }) {
      if (dryRun) return dryRunPreview('products.document-upload', { categoryId: args.categoryId, file: args.file });
      const file = await readLocalFileMeta(args.file, { maxBytes: 8 * 1024 * 1024 });
      const idempotencyKey = newIdempotencyKey();
      return client.request(`fusion/categories/${encodeURIComponent(args.categoryId)}/library-document`, {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: { name: file.name, base64: file.buffer.toString('base64'), idempotencyKey },
        timeoutMs: 120_000,
      });
    },
  },
  {
    name: 'products.quality-state',
    group: 'products',
    description: '读取质检记录与证书列表',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/api/v1/quality/state', source: 'operations' }],
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run(_args, { client }) {
      return client.request('quality/state', { method: 'GET', coalesce: false });
    },
  },
  {
    name: 'products.quality-cert-put',
    group: 'products',
    description: '新增或更新产品证书（新建默认 revision=0；支持 --file 上传 <=50 MB 证书附件）',
    readOnly: false,
    contracts: [{ method: 'PUT', path: '/api/v1/quality/certs/:id', source: 'operations' }],
    inputSchema: {
      type: 'object',
      required: ['id', 'row'],
      properties: {
        id: { type: 'string' },
        row: { type: 'object', description: '含 productId/serial/issuer/kind/issued/expires，可选 revision（新建默认 0）' },
        file: { type: 'string', description: '可选本地证书附件路径' },
      },
      additionalProperties: false,
    },
    async run(args, { client, dryRun }) {
      const path = `quality/certs/${encodeURIComponent(args.id)}`;
      const row = { revision: 0, ...args.row, id: args.id };
      if (dryRun) return dryRunPreview('products.quality-cert-put', { method: 'PUT', path: `/api/v1/${path}`, row, file: args.file || null });
      if (args.file) {
        const meta = await readLocalFileMeta(args.file, { maxBytes: 50 * 1024 * 1024 });
        const form = new FormData();
        form.append('row', JSON.stringify(row));
        form.append('file', new Blob([meta.buffer], { type: meta.mediaType }), meta.name);
        return client.request(path, { method: 'PUT', body: form, timeoutMs: 180_000 });
      }
      return client.request(path, { method: 'PUT', body: row });
    },
  },
  {
    name: 'products.quality-cert-delete',
    group: 'products',
    description: '删除指定产品证书记录',
    readOnly: false,
    contracts: [{ method: 'DELETE', path: '/api/v1/quality/certs/:id', source: 'operations' }],
    inputSchema: {
      type: 'object',
      required: ['id', 'revision'],
      properties: { id: { type: 'string' }, revision: { type: 'integer', minimum: 1 } },
      additionalProperties: false,
    },
    async run(args, { client, dryRun }) {
      const path = `quality/certs/${encodeURIComponent(args.id)}`;
      const body = { id: args.id, revision: args.revision };
      if (dryRun) return dryRunPreview('products.quality-cert-delete', { method: 'DELETE', path: `/api/v1/${path}`, body });
      return client.request(path, { method: 'DELETE', body });
    },
  },
  {
    name: 'products.quality-cert-download',
    group: 'products',
    description: '下载产品证书附件到本地（--out）',
    readOnly: true,
    contracts: [{ method: 'GET', path: '/api/v1/quality/certs/:id/:fileId', source: 'operations' }],
    inputSchema: {
      type: 'object',
      required: ['id', 'fileId', 'out'],
      properties: { id: { type: 'string' }, fileId: { type: 'string' }, out: { type: 'string' } },
      additionalProperties: false,
    },
    async run(args, { client }) {
      return downloadDirect(client, `quality/certs/${encodeURIComponent(args.id)}/${encodeURIComponent(args.fileId)}`, args.out, { timeoutMs: 180_000 });
    },
  },
  {
    name: 'products.quality-batch-put',
    group: 'products',
    description: '新增或更新质检批次记录（新建默认 revision=0，支持可选关联 orderId）',
    readOnly: false,
    contracts: [{ method: 'PUT', path: '/api/v1/quality/batches/:id', source: 'operations' }],
    inputSchema: {
      type: 'object',
      required: ['id', 'row'],
      properties: {
        id: { type: 'string' },
        row: { type: 'object', description: '含 productId/serial/date/checked/failed/inspector/issues/review/notes，可选 orderId 与 revision（新建默认 0）' },
      },
      additionalProperties: false,
    },
    async run(args, { client, dryRun }) {
      const path = `quality/batches/${encodeURIComponent(args.id)}`;
      const body = { revision: 0, ...args.row, id: args.id };
      if (dryRun) return dryRunPreview('products.quality-batch-put', { method: 'PUT', path: `/api/v1/${path}`, body });
      return client.request(path, { method: 'PUT', body });
    },
  },
  {
    name: 'products.quality-batch-delete',
    group: 'products',
    description: '删除指定质检批次记录',
    readOnly: false,
    contracts: [{ method: 'DELETE', path: '/api/v1/quality/batches/:id', source: 'operations' }],
    inputSchema: {
      type: 'object',
      required: ['id', 'revision'],
      properties: { id: { type: 'string' }, revision: { type: 'integer', minimum: 1 } },
      additionalProperties: false,
    },
    async run(args, { client, dryRun }) {
      const path = `quality/batches/${encodeURIComponent(args.id)}`;
      const body = { id: args.id, revision: args.revision };
      if (dryRun) return dryRunPreview('products.quality-batch-delete', { method: 'DELETE', path: `/api/v1/${path}`, body });
      return client.request(path, { method: 'DELETE', body });
    },
  },
];
