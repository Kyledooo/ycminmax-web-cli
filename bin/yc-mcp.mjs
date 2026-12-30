#!/usr/bin/env node
import { startMcpStdioServer } from '../core/mcp.mjs';

const args = process.argv.slice(2);
const overrides = {};
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--origin' && args[i + 1]) overrides.origin = args[++i];
  else if (args[i] === '--config' && args[i + 1]) overrides.configFile = args[++i];
  else if (args[i] === '--session' && args[i + 1]) overrides.sessionFile = args[++i];
}
startMcpStdioServer({ configOverrides: overrides });
