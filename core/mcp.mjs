import { resolveConfig } from './config.mjs';
import { SessionStore } from './session.mjs';
import { YcHttpClient } from './http.mjs';
import { CliError } from './guards.mjs';
import { REGISTRY, findCommand, mcpToolName, runCommand } from './registry.mjs';

const PROTOCOL_VERSION = '2025-03-26';

export function isMcpExposed(cmd) {
  return Boolean(cmd && cmd.name !== 'system.schema' && cmd.mcpExposed !== false);
}

export function buildMcpTools() {
  return REGISTRY.filter(isMcpExposed).map((cmd) => {
    const props = { ...(cmd.inputSchema?.properties || {}) };
    if (!cmd.readOnly) {
      props.dryRun = { type: 'boolean', description: '可选：仅预览请求，不真正执行' };
    }
    return {
      name: mcpToolName(cmd.name),
      description: cmd.description,
      inputSchema: {
        type: 'object',
        ...(cmd.inputSchema?.required ? { required: cmd.inputSchema.required } : {}),
        properties: props,
        additionalProperties: cmd.inputSchema?.additionalProperties ?? false,
      },
      annotations: {
        readOnlyHint: Boolean(cmd.readOnly),
        destructiveHint: !cmd.readOnly && /(delete|cancel|revoke|logout|handover|refund|unpair|suppress)/.test(cmd.name),
      },
    };
  });
}

export async function handleMcpMessage(msg, { client }) {
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') {
    return {
      jsonrpc: '2.0',
      id: msg?.id ?? null,
      error: { code: -32600, message: 'Invalid Request' },
    };
  }
  const hasId = Object.hasOwn(msg, 'id');
  const method = String(msg.method || '');

  if (!hasId) {
    return null;
  }

  try {
    if (method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          protocolVersion: msg.params?.protocolVersion || PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'ycminmax-web-mcp', version: client.config.clientVersion },
        },
      };
    }
    if (method === 'ping') {
      return { jsonrpc: '2.0', id: msg.id, result: {} };
    }
    if (method === 'tools/list') {
      return { jsonrpc: '2.0', id: msg.id, result: { tools: buildMcpTools() } };
    }
    if (method === 'tools/call') {
      const toolName = String(msg.params?.name || '');
      const cmd = findCommand(toolName);
      if (cmd && !isMcpExposed(cmd)) {
        return {
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            content: [{ type: 'text', text: JSON.stringify({ code: 'MCP_FORBIDDEN', message: `涉及密码的命令 ${cmd.name} 仅允许在本地终端通过 CLI 执行，禁止通过 MCP 对话传输明文密码` }, null, 2) }],
            isError: true,
          },
        };
      }
      const rawArgs = msg.params?.arguments && typeof msg.params.arguments === 'object' ? { ...msg.params.arguments } : {};
      const dryRun = Boolean(rawArgs.dryRun);
      delete rawArgs.dryRun;
      try {
        const data = await runCommand(toolName, rawArgs, { client, dryRun });
        return {
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
            structuredContent: data && typeof data === 'object' ? data : { value: data },
            isError: false,
          },
        };
      } catch (err) {
        const payload = {
          code: err?.code || 'CLI_ERROR',
          message: err?.message || String(err),
          ...(err?.status ? { status: err.status } : {}),
          ...(err?.details !== undefined ? { details: err.details } : {}),
        };
        return {
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
            isError: true,
          },
        };
      }
    }
    throw new CliError('METHOD_NOT_FOUND', `Unsupported method: ${method}`, undefined, -32601);
  } catch (err) {
    const rpcCode = err?.status === -32601 ? -32601 : -32603;
    return {
      jsonrpc: '2.0',
      id: msg.id,
      error: { code: rpcCode, message: err?.message || 'Internal error' },
    };
  }
}

export function startMcpStdioServer({ input = process.stdin, output = process.stdout, configOverrides = {}, fetchImpl } = {}) {
  const config = resolveConfig(configOverrides);
  const store = new SessionStore(config.sessionFile);
  const client = new YcHttpClient({ config, store, fetchImpl });

  let buffer = Buffer.alloc(0);
  let framing = 'auto';

  const send = (obj) => {
    if (!obj) return;
    const text = JSON.stringify(obj);
    if (framing === 'lsp') {
      const byteLen = Buffer.byteLength(text, 'utf8');
      output.write(`Content-Length: ${byteLen}\r\n\r\n${text}`);
    } else {
      output.write(`${text}\n`);
    }
  };

  let chain = Promise.resolve();
  const enqueue = (rawText) => {
    chain = chain.then(async () => {
      let msg;
      try {
        msg = JSON.parse(rawText);
      } catch {
        send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
        return;
      }
      const reply = await handleMcpMessage(msg, { client });
      send(reply);
    }).catch((err) => {
      send({ jsonrpc: '2.0', id: null, error: { code: -32603, message: err?.message || 'Internal error' } });
    });
  };

  const drain = () => {
    while (buffer.length > 0) {
      if (framing === 'auto') {
        let trim = 0;
        while (trim < buffer.length && (buffer[trim] === 0x20 || buffer[trim] === 0x09 || buffer[trim] === 0x0d || buffer[trim] === 0x0a)) trim++;
        if (trim > 0) buffer = buffer.subarray(trim);
        if (!buffer.length) return;
        const head = buffer.subarray(0, Math.min(32, buffer.length)).toString('ascii');
        if (/^Content-Length:/i.test(head)) framing = 'lsp';
        else if (head.startsWith('{') || head.includes('\n')) framing = 'line';
        else return;
      }
      if (framing === 'lsp') {
        let sep = buffer.indexOf('\r\n\r\n');
        let sepLen = 4;
        if (sep === -1) {
          sep = buffer.indexOf('\n\n');
          sepLen = 2;
        }
        if (sep === -1) return;
        const header = buffer.subarray(0, sep).toString('ascii');
        const match = /Content-Length:\s*(\d+)/i.exec(header);
        if (!match) {
          buffer = buffer.subarray(sep + sepLen);
          continue;
        }
        const length = Number(match[1]);
        if (buffer.length < sep + sepLen + length) return;
        const body = buffer.subarray(sep + sepLen, sep + sepLen + length).toString('utf8');
        buffer = buffer.subarray(sep + sepLen + length);
        enqueue(body);
      } else {
        const nl = buffer.indexOf('\n');
        if (nl === -1) return;
        const line = buffer.subarray(0, nl).toString('utf8').trim();
        buffer = buffer.subarray(nl + 1);
        if (line) enqueue(line);
      }
    }
  };

  input.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
    drain();
  });
  input.on('end', () => {
    const rest = buffer.toString('utf8').trim();
    if (framing !== 'lsp' && rest) enqueue(rest);
  });

  return { client, done: () => chain };
}
