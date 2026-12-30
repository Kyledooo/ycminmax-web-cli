---
name: ycminmax-web-cli
description: Install, configure, and operate the YCMinMax foreign-trade web app via the zero-dependency `yc` CLI or `yc-mcp` stdio MCP server (workbench, customers, Titan mail center, manual & read-only synced orders, finance, products/quality, work progress, team admin, and cloud-manufacturing interop).
---

# ycminmax-web-cli

## 1. 自检与安装（首次使用）

先检查本机是否已有全局 `yc` 命令：

```sh
yc schema
```

如未安装（Node.js >= 20）：

```sh
npm install -g github:Kyledooo/ycminmax-web-cli
```

（若无 Git 或网络受限，可从 `https://github.com/Kyledooo/ycminmax-web-cli/releases` 下载 `ycminmax-cli-vX.Y.Z.zip` 解压，再用 `node <目录>/bin/yc.mjs` 运行。）

## 2. 配置服务地址与登录

本工具**不内置服务器地址**。首次使用先检查 `yc config show`：

- 若 `wanOrigin` / `lanOrigin` 为空，请向用户询问其正式网页版地址，并写入本机配置（保存在用户目录 `config.json`，升级工具不丢失）：
  ```sh
  yc config set --wan https://<正式外网地址>:8443 [--lan https://<可选内网地址>:8443] [--pilot https://<可选云制造地址>]
  yc system health
  ```
- 若内网使用企业自签 CA，可配置 `NODE_OPTIONS=--use-system-ca`（Node 22+）或 `NODE_EXTRA_CA_CERTS`。
- 核对登录态：`yc auth whoami`（`yc_at` 过期会自动单次刷新）。
- 未登录时请用户在本地终端执行一次登录（切勿要求用户在对话中发送明文密码）：
  ```powershell
  "密码" | yc auth login --login-name <账号> --password-stdin
  ```
  或设置 `YC_CLI_PASSWORD` 后运行 `yc auth login --login-name <账号>`。
- `auth.login` 与 `auth.change-password` 不向 MCP 暴露。

## 3. 调用方式与自发现

- 命令格式：`yc <group> <action> [--flag value] [--input <json|@file>] [--dry-run] [--table]`
- 查看实时全部命令与 JSON Schema：`yc schema [--group <group>]`
- MCP（stdio）：`yc-mcp` 或 `yc mcp`
- 默认输出统一 JSON 信封 `{ ok, command, data, error, meta }`；人工查看加 `--table`。
- 复杂对象/数组或以 `--` 开头的值请用 `--flag=value` 或 `--input '{"...":...}'` / `--input @payload.json`。
- 写操作默认直接执行；不确定影响时加 `--dry-run`（MCP 传 `dryRun: true`）预览。

## 4. 模块速查

- `config` / `system` / `auth`：本机地址配置、健康探测、登录态、设备与改密。
- `workbench`：总览看板、类目洞察、国家客户（`country` 用 3 位 `ccn3` 数字码）、3/14/30 天未跟进提醒、订单汇总。
- `customers`：客户列表/工作区/权限、公海分页（`productId`/`page`）、新增/领取/移交/显式退回公海（`releaseToPublic`）、资料与跟进保存（含 `expectedVersion`）、优先级（含 `customerId`/`customerExpectedVersion`）、附件 `--file`/`--out`。
- `mail`：Titan 摘要/状态/收件人/分组/模板/发信资格、任务创建（`server`/`helper`）、控制（`paused`/`waiting`/`cancelled`/`deleted`/`retry`/`edit`+`patch`）、回执复核（`status`+`evidence`）、草稿/退订、附件、归档、`helper` 配对/解绑（`pairId`）/取消（`enrollmentId`）/邮箱选择。
- `orders`：台账筛选与全部分栏分页、手工建单与 12 项强类型写操作。
- `finance`：经营分析总览、按允许 `metric` 追溯明细、订单汇总。
- `products`：产品类目增删改（不传 `allowedAccountIds` 保留原授权，支持 `grossMarginBps`）、资料库更新（省略字段自动保留原值）与文档上传、质检证书与批次（新建默认 `revision=0`）及附件下载。
- `work`：工作进度读写、桌面工作树只读查看。
- `team`：成员增改启停与交接、团队客户审阅（`ownerAccountId`）与全公司分布、审计日志游标分页（`after`）。
- `pilot`：账号绑定读取/搜索/修改、跟进转云制造状态与提交/草稿/补充（正整数 `targetProjectId` + `title`/`description`）/重试、云制造同步订单只读分栏及分页。

## 5. 永久红线

1. 带 `sourceProjectNumber` 的云制造同步订单恒只读，严禁手工修改。
2. `pilot-bindings` / `pilot-handoffs` / `pilot/*` 严禁 GET 合并或失败自动重试/重放，必须保留 `expectedVersion` 与 `idempotencyKey`；直达链接仅在 `submitted` 输出 `#projects/{projectId}`、`draft` 输出 `#demands/{projectId}`。
3. 严禁向真实客户发送测试邮件。
