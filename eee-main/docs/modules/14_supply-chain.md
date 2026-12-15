# Supply Chain 模块（本地大模型 + AI 助手）

**Status**: active（第一阶段）
**activeModule value**: `supply_chain`

## 背景 / 目标

第一个功能：在本机部署一个大语言模型，并在 Supply Chain 模块里放一个 AI agent 调用它，用自然语言查询物料 / 库存 / 批次 / 临期 / 收货数据。

**设计取舍**
- **运行时用 Ollama**（`http://127.0.0.1:11434`）：Windows 上一键安装、自动后台运行、自动用 GPU（本机 2× RTX 5080，共 32GB 显存）。默认模型 `qwen3:32b`（Q4_K_M，约 20GB，Ollama 自动分到两张卡上，支持工具调用、中英西三语）；`qwen3:14b`（约 9GB）也已安装，可在「本地大模型」页切换，速度更快。
- **本机直连 Ollama**：在模型主机上打开 ERP 时，浏览器直接连 `http://127.0.0.1:11434`（Ollama 默认允许 `localhost` / `127.0.0.1` / `tauri://` 来源跨域）。推理与数据都留在模型主机，不调用任何外部 AI 服务。
- **其他网络经 LLM Gateway**（见下文「外网访问」）：Ollama 本身没有任何鉴权，**绝不直接暴露到公网**；外网请求先经本机的 `scripts/llm-gateway/server.mjs` 校验 ERP 登录与权限，再转发给 Ollama。
- **Agent 只读**：工具全部走现有 `warehouseApi` 的读接口，用的是当前登录用户的 Supabase 会话，RLS 照常生效，agent 能看到的数据不超过用户本人。不提供任何写操作工具（BR-SC-01）。
- **无新增数据库表 / migration**：配置（服务地址、模型、是否深度思考）保存在浏览器 `localStorage`（key `erp_supply_chain_llm`），默认值可用 `VITE_OLLAMA_URL` / `VITE_OLLAMA_MODEL` 环境变量覆盖。

## 业务规则

| 编号 | 规则 |
|---|---|
| BR-SC-01 | AI agent 只能调用只读工具，不能新建 / 修改 / 删除任何 ERP 数据。 |
| BR-SC-02 | 每个工具最多返回 40 行明细（附 total），单轮对话最多 6 次工具调用，防止上下文爆掉或死循环。 |
| BR-SC-03 | 模型回答必须基于工具返回的数据，不得编造数字（写在 system prompt 中）；回答语言跟随界面语言。 |
| BR-SC-04 | 外网只能经 LLM Gateway 访问模型：必须带有效的 ERP 登录凭证，且该用户有 `supply_chain.ai_agent.use` 权限；只转发 `GET /api/version`、`/api/tags`、`/api/ps` 和 `POST /api/chat`，拉取 / 删除 / 创建模型等接口一律拒绝。 |

## Routes / Screens

| screen | File | Description |
|---|---|---|
| `agent`（默认） | `src/pages/supplyChain/AgentChatPage.tsx` | AI 助手聊天界面：示例问题、显示工具调用过程、Markdown 表格回答、停止 / 清空；需权限 `supply_chain.ai_agent.use` |
| `model` | `src/pages/supplyChain/LocalModelPage.tsx` | 本地大模型：Ollama 在线状态与版本、已加载到显存的模型、选择模型、深度思考开关、一键测试 |

## Components / Services

| File | Purpose |
|---|---|
| `src/pages/supplyChain/SupplyChainModule.tsx` | 模块外壳（侧栏 + 头部），路由两个子页面 |
| `src/services/ollamaApi.ts` | Ollama 客户端：配置读写、`/api/version`、`/api/tags`、`/api/ps`、`/api/chat`（非流式 + tools）；每个请求都带 `Authorization: Bearer <Supabase access token>`（给 LLM Gateway 鉴权用，本机 Ollama 会忽略） |
| `scripts/llm-gateway/server.mjs` | LLM Gateway（零依赖 Node）：校验 ERP 登录 + `supply_chain.ai_agent.use` 权限后转发到 Ollama；`npm run llm-gateway` 手动启动 |
| `scripts/llm-gateway/start-gateway.cmd` | 开机自启用的启动脚本（计划任务调用），日志写到同目录 `gateway.log` |
| `src/services/supplyChainAgent.ts` | Agent：system prompt、6 个只读工具、工具调用循环 `runAgentTurn()` |
| `src/locales/{zh,en,es}/supplyChain.json` | i18n 命名空间 `supplyChain` |

## Agent 工具

| 工具 | 数据来源 | 用途 |
|---|---|---|
| `search_items` | `listItems()` → `item` | 按 SKU / 名称 / 类型查物料主数据 |
| `get_inventory_balance` | `listBalance()` → RPC `wh_list_balance` | 现存量（按物料汇总 + 批次 / 库位明细） |
| `list_expiring_lots` | `listExpiring()` → RPC `wh_list_expiring` | N 天内临期 / 已过期批次 |
| `list_lots` | `listLots()` → `lot` | 按状态列批次 |
| `list_recent_transactions` | `listTransactions()` → RPC `wh_list_transactions` | 最近库存流水 |
| `list_goods_receipts` | `listGoodsReceipts()` → `goods_receipt` | 收货单 |

## 权限

`PERMISSION_STRUCTURE.supply_chain`：
- 模块访问：`user_module_access.module_id = 'supply_chain'`（在「用户与权限」里给用户勾选，首页才显示卡片）
- `module_permissions.manage`
- `ai_agent.use` — 使用 AI 助手（「本地大模型」页不需要此权限）

## Database Tables / RPC

无新增。

## 部署（本机）

1. 安装 Ollama：https://ollama.com/download（本机已装，v0.40.18）
2. 下载模型：`ollama pull qwen3:32b`（本机已有；`qwen3:14b` 也已有）
3. `npm run dev`，登录后进入 Supply Chain → 本地大模型，确认「运行中」。

## 外网访问（LLM Gateway + Tailscale Funnel）

```
浏览器（任意网络） ──https──▶ Tailscale Funnel :8443 ──▶ LLM Gateway 127.0.0.1:11435 ──▶ Ollama 127.0.0.1:11434
```

- **公网地址**：`https://howarddesktop.tail42466f.ts.net:8443`（Tailscale Funnel，8443 端口）。同一台机器 443 端口的 Funnel（`/` → `127.0.0.1:8765`）是另一项已有服务，与本模块无关，不要改动。
- **鉴权流程**（`server.mjs`）：`Authorization: Bearer <token>` → Supabase `/auth/v1/user` 校验 → `erp_user`（`auth_user_id` 对应、`is_active`）→ `user_permission_grant` 中有 `supply_chain / ai_agent / use`。结果按 token 缓存 60 秒。错误：缺 token / 无效 → 401，无权限 → 403，非白名单接口 → 404，非白名单来源 → 403。
- **CORS**：默认只允许 `localhost`、`127.0.0.1`、`tauri://` 来源；线上 ERP 域名需加到环境变量 `LLM_GATEWAY_ORIGINS`（逗号分隔）。
- **配置**：Gateway 读取 `eee-main/.env.local` 里的 `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY`（与前端相同）；可选 `LLM_GATEWAY_PORT`（默认 11435）、`OLLAMA_URL`（默认 `http://127.0.0.1:11434`）。
- **前端怎么连**：在「本地大模型」页把服务地址改成公网地址；或在部署环境设置 `VITE_OLLAMA_URL=https://howarddesktop.tail42466f.ts.net:8443`，作为所有浏览器的默认值。
- **日志**：每次 `/api/chat` 打印一行（时间、用户名、状态码、耗时），不记录对话内容。
- **前提**：模型主机必须开机联网，且 Ollama、Gateway、Tailscale 都在运行。
- **开机自启**：Windows 计划任务 `ERP LLM Gateway`（当前用户登录 Windows 后 30 秒启动；崩溃后每分钟自动重启）→ `conhost --headless` 运行 `scripts/llm-gateway/start-gateway.cmd`，无窗口，输出追加到 `scripts/llm-gateway/gateway.log`（已 gitignore）。Ollama 和 Tailscale 各自有开机自启。
  - 手动启动 / 停止：`Start-ScheduledTask -TaskName 'ERP LLM Gateway'` / `Stop-ScheduledTask -TaskName 'ERP LLM Gateway'`
  - 删除自启：`Unregister-ScheduledTask -TaskName 'ERP LLM Gateway'`
  - 注意：需要**登录 Windows** 后才会启动（未登录时不运行）。
- **关闭外网访问**：`tailscale funnel --https=8443 off`（不影响 443 上的其他服务）。

**已验证（2026-12-14）**：无 token → 401、伪造 token → 401、`/api/pull` → 404、陌生来源 → 403；有权限的用户经公网地址完成一整轮 agent 对话（工具调用 + 回答）。
