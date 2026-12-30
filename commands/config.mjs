import { clearSavedConfig, normalizeOrigin, readSavedConfigSync, writeSavedConfig } from '../core/config.mjs';
import { CliError, dryRunPreview } from '../core/guards.mjs';

export const configCommands = [
  {
    name: 'config.show',
    group: 'config',
    description: '查看当前本机配置的服务入口、云制造基址与会话文件路径',
    readOnly: true,
    contracts: [],
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run(_args, { client }) {
      const saved = readSavedConfigSync(client.config.configFile);
      return {
        configFile: client.config.configFile,
        sessionFile: client.config.sessionFile,
        clientVersion: client.config.clientVersion,
        effective: {
          explicitOrigin: client.config.explicitOrigin || null,
          lanOrigin: client.config.lanOrigin || null,
          wanOrigin: client.config.wanOrigin || null,
          pilotOrigin: client.config.pilotOrigin || null,
        },
        saved: {
          wanOrigin: saved.wanOrigin || null,
          lanOrigin: saved.lanOrigin || null,
          pilotOrigin: saved.pilotOrigin || null,
          updatedAt: saved.updatedAt || null,
        },
      };
    },
  },
  {
    name: 'config.set',
    group: 'config',
    description: '配置本机服务地址（保存在用户目录 config.json，升级工具不会丢失；传空字符串可清除单项）',
    readOnly: false,
    contracts: [],
    inputSchema: {
      type: 'object',
      properties: {
        wan: { type: 'string', description: '外网正式服务地址，如 https://api.example.com:8443' },
        lan: { type: 'string', description: '可选内网优先地址，如 https://192.168.x.x:8443' },
        pilot: { type: 'string', description: '可选云制造系统跳转基址，如 https://192.168.x.x' },
      },
      additionalProperties: false,
    },
    async run(args, { client, dryRun }) {
      if (args.wan === undefined && args.lan === undefined && args.pilot === undefined) {
        throw new CliError('VALIDATION_ERROR', '至少提供 wan、lan 或 pilot 之一');
      }
      const prev = readSavedConfigSync(client.config.configFile);
      const next = {
        wanOrigin: args.wan !== undefined ? normalizeOrigin(args.wan) : (prev.wanOrigin || ''),
        lanOrigin: args.lan !== undefined ? normalizeOrigin(args.lan) : (prev.lanOrigin || ''),
        pilotOrigin: args.pilot !== undefined ? normalizeOrigin(args.pilot) : (prev.pilotOrigin || ''),
      };
      if (dryRun) return dryRunPreview('config.set', { configFile: client.config.configFile, config: next });
      const saved = await writeSavedConfig(client.config.configFile, next);
      return { configFile: client.config.configFile, ...saved };
    },
  },
  {
    name: 'config.clear',
    group: 'config',
    description: '清除本机保存的服务地址配置文件',
    readOnly: false,
    contracts: [],
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run(_args, { client, dryRun }) {
      if (dryRun) return dryRunPreview('config.clear', { configFile: client.config.configFile });
      await clearSavedConfig(client.config.configFile);
      return { cleared: true, configFile: client.config.configFile };
    },
  },
];
