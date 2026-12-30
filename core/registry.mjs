import fs from 'node:fs/promises';
import { CliError } from './guards.mjs';
import { authCommands } from '../commands/auth.mjs';
import { configCommands } from '../commands/config.mjs';
import { workbenchCommands } from '../commands/workbench.mjs';
import { customerCommands } from '../commands/customers.mjs';
import { mailCommands } from '../commands/mail.mjs';
import { orderCommands } from '../commands/orders.mjs';
import { financeCommands } from '../commands/finance.mjs';
import { productCommands } from '../commands/products.mjs';
import { workCommands } from '../commands/work.mjs';
import { teamCommands } from '../commands/team.mjs';
import { pilotCommands } from '../commands/pilot.mjs';

export const REGISTRY = Object.freeze([
  ...authCommands,
  ...configCommands,
  ...workbenchCommands,
  ...customerCommands,
  ...mailCommands,
  ...orderCommands,
  ...financeCommands,
  ...productCommands,
  ...workCommands,
  ...teamCommands,
  ...pilotCommands,
]);

export function mcpToolName(commandName) {
  return `yc_${commandName.replace(/[.-]/g, '_')}`;
}

const BY_NAME = new Map(REGISTRY.map((c) => [c.name, c]));
const BY_MCP = new Map(REGISTRY.map((c) => [mcpToolName(c.name), c]));

export function findCommand(nameOrTool) {
  return BY_NAME.get(nameOrTool) || BY_MCP.get(nameOrTool) || null;
}

export function validateArgs(schema, args) {
  if (!schema || typeof schema !== 'object') return args || {};
  const value = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
  const props = schema.properties || {};

  if (Array.isArray(schema.required)) {
    for (const key of schema.required) {
      if (value[key] === undefined || (value[key] === null && !allowsNull(props[key]))) {
        throw new CliError('VALIDATION_ERROR', `缺少必填参数: ${key}`, { field: key });
      }
    }
  }
  if (schema.additionalProperties === false) {
    for (const key of Object.keys(value)) {
      if (!Object.hasOwn(props, key)) {
        throw new CliError('VALIDATION_ERROR', `未知参数: ${key}`, { field: key, allowed: Object.keys(props) });
      }
    }
  }
  for (const [key, def] of Object.entries(props)) {
    if (value[key] === undefined) continue;
    checkValueType(key, value[key], def);
  }
  return value;
}

function allowsNull(def) {
  if (!def?.type) return false;
  return Array.isArray(def.type) ? def.type.includes('null') : def.type === 'null';
}

function checkValueType(key, val, def) {
  if (!def) return;
  if (def.enum && !def.enum.includes(val)) {
    throw new CliError('VALIDATION_ERROR', `参数 ${key} 取值无效，允许: ${def.enum.join(', ')}`, { field: key, value: val });
  }
  if (!def.type) return;
  const types = Array.isArray(def.type) ? def.type : [def.type];
  const matched = types.some((t) => {
    if (t === 'null') return val === null;
    if (t === 'string') return typeof val === 'string';
    if (t === 'boolean') return typeof val === 'boolean';
    if (t === 'integer') return Number.isSafeInteger(val);
    if (t === 'number') return typeof val === 'number' && Number.isFinite(val);
    if (t === 'array') return Array.isArray(val);
    if (t === 'object') return val !== null && typeof val === 'object' && !Array.isArray(val);
    return true;
  });
  if (!matched) {
    throw new CliError('VALIDATION_ERROR', `参数 ${key} 类型错误，期望: ${types.join('|')}`, { field: key, value: val });
  }
  if (typeof val === 'number') {
    if (def.minimum !== undefined && val < def.minimum) {
      throw new CliError('VALIDATION_ERROR', `参数 ${key} 不能小于 ${def.minimum}`, { field: key, value: val });
    }
    if (def.maximum !== undefined && val > def.maximum) {
      throw new CliError('VALIDATION_ERROR', `参数 ${key} 不能大于 ${def.maximum}`, { field: key, value: val });
    }
  }
  if (Array.isArray(val)) {
    if (def.minItems !== undefined && val.length < def.minItems) {
      throw new CliError('VALIDATION_ERROR', `参数 ${key} 至少需要 ${def.minItems} 项`, { field: key });
    }
    if (def.maxItems !== undefined && val.length > def.maxItems) {
      throw new CliError('VALIDATION_ERROR', `参数 ${key} 最多允许 ${def.maxItems} 项`, { field: key });
    }
  }
}

export async function runCommand(nameOrTool, rawArgs, ctx) {
  const cmd = findCommand(nameOrTool);
  if (!cmd) {
    throw new CliError('UNKNOWN_COMMAND', `未找到命令: ${nameOrTool}`);
  }
  const args = validateArgs(cmd.inputSchema, rawArgs);
  return cmd.run(args, { ...ctx, registry: REGISTRY });
}

export function coerceFlagValue(raw, schemaDef) {
  if (raw === undefined) return undefined;
  if (!schemaDef) {
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    if (raw === 'null') return null;
    if (/^-?\d+$/.test(raw) && Number.isSafeInteger(Number(raw))) return Number(raw);
    if ((raw.startsWith('{') && raw.endsWith('}')) || (raw.startsWith('[') && raw.endsWith(']'))) {
      try { return JSON.parse(raw); } catch {}
    }
    return raw;
  }
  const types = Array.isArray(schemaDef.type) ? schemaDef.type : [schemaDef.type];
  if (raw === 'null' && types.includes('null')) return null;
  if (types.includes('boolean') && (raw === 'true' || raw === 'false')) return raw === 'true';
  if ((types.includes('integer') || types.includes('number')) && /^-?\d+(\.\d+)?$/.test(raw)) {
    return Number(raw);
  }
  if (types.includes('object') || types.includes('array')) {
    try { return JSON.parse(raw); }
    catch {
      throw new CliError('VALIDATION_ERROR', `JSON 参数解析失败: ${raw.slice(0, 80)}`);
    }
  }
  return raw;
}

export async function parseInputSpec(spec) {
  if (!spec) return {};
  const text = spec.startsWith('@')
    ? await fs.readFile(spec.slice(1), 'utf8')
    : spec;
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('顶层必须是 JSON 对象');
    }
    return parsed;
  } catch (err) {
    throw new CliError('VALIDATION_ERROR', `--input JSON 解析失败: ${err.message}`);
  }
}

export function formatHelp(groupFilter = '') {
  const lines = ['yc - YCMinMax Web CLI / MCP', ''];
  lines.push('用法:');
  lines.push('  yc config set --wan <https://...> [--lan <https://...>] [--pilot <https://...>]');
  lines.push('  yc <group> <action> [--flag value] [--input <json|@file>] [--dry-run] [--table]');
  lines.push('  yc schema [--group <group>]');
  lines.push('  yc mcp');
  lines.push('');
  lines.push('全局选项: --origin <url>  --config <path>  --session <path>  --dry-run  --table  --input <json|@file>');
  lines.push('');
  const groups = [...new Set(REGISTRY.map((c) => c.group))].filter((g) => !groupFilter || g === groupFilter);
  for (const g of groups) {
    lines.push(`[${g}]`);
    for (const cmd of REGISTRY.filter((c) => c.group === g)) {
      const tag = cmd.readOnly ? 'read ' : 'write';
      const cliName = cmd.name.replace('.', ' ');
      lines.push(`  ${cliName.padEnd(32)} (${tag})  ${cmd.description}`);
    }
    lines.push('');
  }
  return lines.join('\n').trimEnd();
}
