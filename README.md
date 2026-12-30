# ycminmax-web-cli

零第三方依赖的 Node.js ESM **CLI (`yc`) + stdio MCP (`yc-mcp`) + Agent Skill (`SKILL.md`)**，用于让终端型 AI（Codex、Claude Code、Antigravity、OpenCode、OpenClaw）和桌面 AI（Claude Desktop、Cursor）直接操作外贸客户开发正式网页版。

> 本仓库**不含任何内置服务器地址、账号、密码或后端源码**；服务地址与登录会话全部保存在用户本机配置目录（Windows `%APPDATA%\yc-cli\` / macOS & Linux `~/.config/yc-cli/`），覆盖升级工具不会丢失配置和登录态。

## 给 AI 客户端的一键安装指引

直接把本仓库地址交给你的 AI Agent（Codex / Claude Code / Antigravity / OpenCode / OpenClaw）：

1. **一行全局安装（推荐，Node.js >= 20）**：
   ```sh
   npm install -g github:Kyledooo/ycminmax-web-cli
   ```
   或从 [GitHub Releases](https://github.com/Kyledooo/ycminmax-web-cli/releases) 下载 `ycminmax-cli-vX.Y.Z.zip` 解压后执行 `node bin/yc.mjs ...`（或 `npm link`）。
2. **加载技能说明**：读取仓库根目录的 [`SKILL.md`](./SKILL.md)（或装入对应 Agent 的 skills 目录）。
3. **配置本机服务地址**（首次使用只需配置一次，向管理员获取实际网址）：
   ```sh
   yc config set --wan https://<你的外网正式地址>:8443 --lan https://<可选内网地址>:8443 --pilot https://<可选云制造地址>
   yc system health
   ```
4. **用本人账号登录一次**（仅保存本机用户可读 Cookie，不保存密码）：
   ```powershell
   # PowerShell 示例（避免密码进入命令历史）
   "你的密码" | yc auth login --login-name 你的账号 --password-stdin
   yc auth whoami
   ```

## MCP 配置（Claude Desktop / Cursor 等）

完成上述全局安装、配置地址和终端登录后，在 MCP 配置中添加：

```json
{
  "mcpServers": {
    "ycminmax": {
      "command": "yc-mcp"
    }
  }
}
```

> 若未全局安装，可将 `"command"` 设为 `"node"`、`"args"` 设为 `["<解压路径>/bin/yc-mcp.mjs"]`。涉及明文密码的 `auth.login` 与 `auth.change-password` 默认不向 MCP 暴露。

## 升级方式

- 全局安装用户：重新执行 `npm install -g github:Kyledooo/ycminmax-web-cli`
- ZIP 解压用户：下载最新 Release 压缩包直接覆盖原目录即可
- Git 克隆用户：在目录内执行 `git pull`

## 自测

```sh
npm test
```

## 安全与红线

- 本机仅保存当前用户可读的 `config.json` 与 `session.json`（Cookie），不存明文密码；内网自签 CA 可通过 `NODE_OPTIONS=--use-system-ca`（Node 22+）或 `NODE_EXTRA_CA_CERTS` 信任。
- 云制造同步订单（带 `sourceProjectNumber`）恒只读禁写。
- 云制造互通接口（`pilot-bindings` / `pilot-handoffs`）禁 GET 合并、禁自动重试/重放、保留 `expectedVersion` 与 `idempotencyKey`。
- 严禁向真实客户发送测试邮件。
