#!/usr/bin/env node
import { resolveConfig } from '../core/config.mjs';
import { SessionStore } from '../core/session.mjs';
import { YcHttpClient } from '../core/http.mjs';
import { CliError } from '../core/guards.mjs';
import { emit, envelopeErr, envelopeOk } from '../core/output.mjs';
import { coerceFlagValue, findCommand, formatHelp, parseInputSpec, runCommand } from '../core/registry.mjs';
import { startMcpStdioServer } from '../core/mcp.mjs';

const BOOLEAN_GLOBAL_FLAGS = new Set(['dry-run', 'dryRun', 'table', 'json', 'help', 'password-stdin', 'passwordStdin']);

function parseBoolFlag(value) {
  if (value === true) return true;
  if (value === false || value === undefined || value === null) return false;
  const s = String(value).trim().toLowerCase();
  if (['false', '0', 'no', 'off', ''].includes(s)) return false;
  return true;
}

function parseArgv(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (!token.startsWith('--')) {
      if (token === '-h') flags.help = true;
      else positionals.push(token);
      continue;
    }
    const eq = token.indexOf('=');
    if (eq > 2) {
      flags[token.slice(2, eq)] = token.slice(eq + 1);
      continue;
    }
    const key = token.slice(2);
    const next = argv[i + 1];
    if (BOOLEAN_GLOBAL_FLAGS.has(key)) {
      if (next !== undefined && /^(true|false|0|1)$/i.test(next)) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
      continue;
    }
    if (next === undefined || next.startsWith('--')) {
      flags[key] = true;
    } else {
      flags[key] = next;
      i++;
    }
  }
  return { positionals, flags };
}

function kebabToCamel(str) {
  return str.replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
}

async function readStdinText() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
}

async function main() {
  const { positionals, flags } = parseArgv(process.argv.slice(2));
  const table = parseBoolFlag(flags.table);
  const dryRun = parseBoolFlag(flags['dry-run']) || parseBoolFlag(flags.dryRun);
  const passwordStdin = parseBoolFlag(flags['password-stdin']) || parseBoolFlag(flags.passwordStdin);
  const configOverrides = {};
  if (flags.origin) configOverrides.origin = String(flags.origin);
  if (flags.session) configOverrides.sessionFile = String(flags.session);
  if (flags.config) configOverrides.configFile = String(flags.config);

  if (!positionals.length || positionals[0] === 'help' || parseBoolFlag(flags.help)) {
    process.stdout.write(`${formatHelp(flags.group ? String(flags.group) : '')}\n`);
    return;
  }

  if (positionals[0] === 'mcp') {
    startMcpStdioServer({ configOverrides });
    return;
  }

  let commandName = positionals[0];
  if (commandName === 'schema') commandName = 'system.schema';
  else if (commandName === 'health') commandName = 'system.health';
  else if (positionals.length >= 2) commandName = `${positionals[0]}.${positionals[1]}`;

  const cmd = findCommand(commandName);
  if (!cmd) {
    emit(envelopeErr(commandName, new CliError('UNKNOWN_COMMAND', `未知命令: ${commandName}（运行 yc help 查看全部命令）`)), { table });
    process.exitCode = 2;
    return;
  }

  const globalKeys = new Set(['origin', 'config', 'session', 'dry-run', 'dryRun', 'table', 'json', 'input', 'help', 'password-stdin', 'passwordStdin']);
  const baseArgs = flags.input ? await parseInputSpec(String(flags.input)) : {};
  const args = { ...baseArgs };
  const props = cmd.inputSchema?.properties || {};
  for (const [key, raw] of Object.entries(flags)) {
    if (globalKeys.has(key)) continue;
    const mapped = Object.hasOwn(props, key) ? key : kebabToCamel(key);
    if (raw === true) {
      args[mapped] = true;
    } else {
      args[mapped] = coerceFlagValue(String(raw), props[mapped]);
    }
  }

  if (cmd.name === 'auth.login' && !args.password) {
    if (passwordStdin) args.password = await readStdinText();
    else if (process.env.YC_CLI_PASSWORD) args.password = process.env.YC_CLI_PASSWORD;
  }

  const config = resolveConfig(configOverrides);
  const store = new SessionStore(config.sessionFile);
  const client = new YcHttpClient({ config, store });

  try {
    const data = await runCommand(cmd.name, args, { client, dryRun });
    emit(envelopeOk(cmd.name, data, { origin: client.activeOrigin || undefined, dryRun }), { table });
  } catch (err) {
    emit(envelopeErr(cmd.name, err, { origin: client.activeOrigin || undefined }), { table });
    process.exitCode = 1;
  }
}

main().catch((err) => {
  emit(envelopeErr(null, err));
  process.exitCode = 1;
});
