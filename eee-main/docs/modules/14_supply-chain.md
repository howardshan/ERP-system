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
| BR-SC-05 | 文件库文件只存在模型主机本地磁盘（默认 `C:\ERP-Uploads`，环境变量 `ERP_UPLOAD_DIR` 可改），不上传 Supabase 或任何云端。文件库**没有删除 / 移动 / 改名接口**，上传即永久保留（与「不删除不移动现有资料」的规则一致）。 |
| BR-SC-06 | 文件库访问权限：列表与下载需 `supply_chain.documents.view`，上传需 `supply_chain.documents.upload`（以 view 为前提）。仅允许文档 / 图片 / 视频 / 音频 / 压缩包的白名单扩展名（其他 415），单文件最大 5 GB（超出 413），空文件拒绝（400）。 |
| BR-SC-07 | Claude（开发助手）不得读取上传文件夹：用户级 `~/.claude/settings.json` 的 `permissions.deny` 已加 `Read(//C:/ERP-Uploads/**)`、`Edit(//C:/ERP-Uploads/**)`（及 `//c/` 写法）。该规则拦截 Claude 的文件工具及涉及该路径的命令，不是操作系统级隔离；网关进程自身读写不受影响。 |
| BR-SC-08 | Agent 只说知道的：数字 / 批次 / 日期 / 状态必须来自工具结果或档案，查不到就说查不到，推断要标明；指路只能用真实存在的模块名（`agent/RULES.md`、`agent/TOOLS.md`）。日期差由代码预先算好（`*_days_ago` / `*_days_left`），模型不自己算。 |
| BR-SC-09 | 数据不出本机：网关拒绝所有 Ollama 云端模型（名称含 `cloud`，返回 403）；agent 拒绝把资料发往任何外部网络或其他 AI。公司真实信息（COMPANY / MEMORY）只放本机 `C:\ERP-Agent`，不进 git、不进网页打包文件。 |
| BR-SC-10 | 不与 Claude 共享公司数据：Claude 不读取 `C:\ERP-Uploads`、`C:\ERP-Agent`（用户级 deny 规则），不查询真实业务数据；测试和微调一律用 Claude 生成的假数据（另起测试网关，挂假的档案和上传目录），真实数据由用户在本机运行。 |
| BR-SC-11 | 资料审阅只在本机运行：`review-docs.mjs` 进程启动即加网络锁，只允许连接本机（127.0.0.1 / localhost / ::1），拒绝云模型；摘录与报告只写入 `C:\ERP-Agent`，控制台只打印计数，不打印文件名和内容。视频 / 音频 / 图片在本机转文字：语音识别的 Python 进程同样加网络锁（只连本机、Hugging Face 离线），截帧写临时目录、用完即删。 |
| BR-SC-12 | 自测只用假数据：自测清单 `selftest/SELFTEST.md` 的每一项在独立进程里运行，进程启动即加网络锁（只能连本机），只用 `selftest/fixtures/` 的假 ERP 数据、假档案和现场生成的假文件，不读 `C:\ERP-Uploads` / `C:\ERP-Agent`、不连数据库。网页「自测」需要 ai_agent · use 权限。 |
| BR-SC-13 | 微调数据先用假数据：`finetune/` 生成的训练集和考题全部来自虚构世界（产品 DM-、工单 DWO-、批次 DL-，随机编造），系统提示用假公司档案；工具结果由真实工具代码算出，但只接 `finetune/fake-world.ts`，不连数据库、不读 `C:\ERP-Uploads` / `C:\ERP-Agent`。输出目录 `finetune/out/` 不提交到 git。检查器可选读取本机的屏蔽词文件（`FINETUNE_BLOCKLIST`，例如真实人名），命中时只报行号和编号、不打印原词。对比评测只用本机 Ollama，拒绝云模型。 |
| BR-SC-14 | 采购数据只读：采购部的 MRP Excel 表由模型主机按 `MRP_FILE` 只读打开，网关和 agent 都不写这个文件；查询接口 `/mrp/*` 需 `ai_agent.use`。回答带表格最后保存时间（`as_of`）。供应商邮箱、电话等联系方式不返回给 agent。`npm run agent:mrp-check` 只打印认出的表名、列名和行数，不打印任何单元格内容（Claude 只看这个输出，不打开真表）。 |
| BR-SC-16 | 采购数据以 ERP 数据库为准（M-176，2026-12-15 用户决定）：MRP 表导入后在 ERP 里维护。表 `mrp_item` / `mrp_po_line` / `mrp_vendor` / `mrp_item_vendor` / `sc_dataset` / `sc_dataset_row` **只能新增和修改，不能删除**（没有 DELETE 策略，DELETE / TRUNCATE 权限已收回）；每次有内容变化的修改，旧值和新值都写进 `sc_change_log`。权限：`purchasing.view` 读、`purchasing.edit` 新增 / 修改、`purchasing.import` 导入，由 RLS（`sc_has_perm()`）在数据库里强制。供应商联系方式只在「供应商」页显示，AI 助手的工具不返回。 |
| BR-SC-17 | 导入表格：模型主机上的网关读取 MRP 表（`MRP_FILE`）或文件库里的 .xlsx / .xlsm / .csv，用**导入人自己的登录身份**写库（不用 service key）。默认「只补新增」：数据库里已有的记录不动；「用表格覆盖」才更新已有记录（旧值进修改记录）。每一页表格都完整存成数据表；同一页再导入是新增一个版本，旧版本保留并标记为旧。网关日志只记数量。有密码保护的 Excel（加密文件）读不了，导入页会直接提示「有密码保护」，需要另存一份不带密码的再导入。 |
| BR-SC-18 | 物料页的计划数字（M-177，2026-12-16 用户决定）：① **预计到货**：采购在采购单行填「预计到货」(ETA)；没填的按「下单日 + 交期」估算并标「估」，交期先取 MRP 表的 Lead Time (Months)，没有再取供货关系里写的交期（3 weeks / 45 days）；都没有就显示未知。「下次到货」= 今天及以后最早的一个日期；日期已过还没到齐的行单独提示。在途计算不变（所有没到齐、状态不是 Received / Closed / Cancelled 的行都算）。② **在产订单** = 销售订单里 Balance Qty > 0 的订单。③ **未来 7 / 14 / 21 天用量**两种并列：按订单 = 承诺交期在今天起 7/14/21 天内的未交订单 × BOM（逐层展开，只算 MRP 里的原料，单位按表格原样：订单单位与 BOM 单位一致）；按历史 = 近 3 个月平均月用量 ÷ 30.4 × 天数。④ **提料**：已提 = 用量历史本月 QtyUsed 合计；还要提 = 全部未交订单 × BOM。⑤ **历年用量** = 用量历史按年汇总（前三个整年 + 今年至今）。数据来源按表头找最新导入的表：用量历史（ItemCode / ReferenceDate / QtyUsed）、销售订单（ItemCode / SalesOrderNo / PromiseDate / Balance Qty）、BOM（BillNo / ComponentItemCode / QuantityPerBill / CurrentBillRevision）。计算在数据库视图里实时进行（M-177，M-178 提速到 1 秒以内）。页面会显示这些表的日期范围；销售订单所有承诺交期都已过、或用量超过 45 天没更新时，提示重新导出导入。 |
| BR-SC-19 | AI 助手多对话与记忆（2026-12-15）：每个用户可以开多个对话（新建 / 切换 / 改名 / 归档，不删除），对话保存在本机浏览器（`localStorage`，按登录用户分开，换电脑看不到），切到别的对话时原对话继续运行，同一浏览器的其他标签页会同步。记忆：模型一次只能看 16k token，聊天记录预算 6000 token；每次提问前先把较早轮次的工具结果缩短（后面的回答已经用过它），仍超预算就由本机模型把较早的轮次整理成摘要（只根据对话内容，不加入新信息），最近 2 轮原样保留；摘要随系统提示一起发给模型。可在「对话记忆」里查看摘要、手动「现在整理」。摘要请求不带系统消息，所以网关不会加上助手人设。 |
| BR-SC-20 | 每个 agent 自己的 SOUL 和记忆、硬性准则改不了（M-179，2026-12-16 用户决定）：① 每人可以建**多个 agent**（名字 + SOUL + 记忆），第一次打开 AI 助手时自动建一个「我的助手」；新 agent 的 SOUL 从公司 `SOUL.md` 复制，记忆从空白开始。② **硬性准则**（`RULES.md`：只说知道的、只读、数据不出公司等）全公司统一，放在模型主机，不在数据库里；网关拼人设时 RULES 放最前面，agent 的 SOUL 和记忆之后再重复一遍「硬性准则提醒」，聊天和设置页都改不了。③ **改记忆 / SOUL**：用户在聊天里明确说「记住……」「以后回答……」时，agent 用 `update_agent_memory` / `update_agent_soul` 改**自己**的记忆 / SOUL（只能新增一行、删除含某段字的整行、替换某段字），聊天里会显示「已更新」；也可以在设置页直接改。每次改动（名字 / SOUL / 记忆）都记下改前改后，在设置页「修改记录」里看。上限：SOUL 4000 字、记忆 6000 字。④ **共享**：主人可以把 agent 共享给指定的人或所有能用 AI 助手的人；对方**能用、不能改**（用到它的 SOUL 和记忆，但改记忆的工具会拒绝）；对方的对话只有对方看得到。取消共享 = 关掉（行保留）。⑤ 对话从本机浏览器改存到数据库 `sc_agent_chat`（只有本人看得到，换电脑也在）；以前存在浏览器里的对话第一次打开时复制到第一个 agent 里（浏览器里的原样保留）。⑥ 不删除：agent 和对话只能归档；数据库收回 DELETE / TRUNCATE。 |
| BR-SC-21 | 供应链问题都先查再答（2026-12-16 用户要求：「supply chain 的所有问题都可以回答」）：流程是「提问 → 模型判断要不要查数据 → 选工具 / 选表 → 按关键字只拉相关的行 → 根据结果回答」，全部只读、用提问人自己的登录身份（RLS 决定能看什么）。新增三个工具：① `material_plan`：每个原料的下次到货（ETA，没有就按下单日 + 交期估算并标明）、每条未到齐 PO 的到货日、未来 7/14/21 天按订单和按平均的需求、承诺日已过的量、在产订单数、还要提料、本月已提料、近三年和今年的用量、近 12 个月用量，规则与物料页一致（BR-SC-18），一次最多 12 个物料，数据缓存 2 分钟；② `list_data_tables`：所有导入表格的当前版本（标题、来源页、行数、栏位名）；③ `query_data_table`：按表编号（必须来自 `list_data_tables`）和关键字读行，一次最多 30 行，可翻页，栏位用表头名字，过长的内容截断，旧版本不读。查导入的表必须按顺序（用户要求）：**先**调用 `list_data_tables` 看标题、来源页、栏位名和说明，按栏位名选表，用清单里的编号去查；不许猜表名（传表名而不是编号时，工具不返回数据，只返回表清单让它重选）；清单里确实没有合适的表，才自己判断下一步；都没有才说查不到，并说明看过哪些表。 |
| BR-SC-15 | 文件检索只在本机：检索索引由本机 Ollama 的向量模型（`EMBED_MODEL`，默认 bge-m3）生成，存放在 `C:\ERP-Agent\doc-index\`（私有 agent 目录，Claude 不读），不出本机；查询接口 `/docs/search` 需 `documents.view`。agent 引用文件内容时必须写明出处文件名，片段里没有答案就说查不到。 |

## Routes / Screens

| screen | File | Description |
|---|---|---|
| `agent`（默认） | `src/pages/supplyChain/AgentChatPage.tsx` | AI 助手聊天界面：左上选 agent（自己的和别人共享的）、新建 agent、齿轮打开 agent 设置（BR-SC-20）；左侧对话列表（多个对话，新建 / 改名 / 归档，BR-SC-19），示例问题、显示工具调用过程、Markdown 表格回答、停止；「记忆 N%」打开对话记忆（摘要、现在整理）；需权限 `supply_chain.ai_agent.use` |
| `materials` | `src/pages/supplyChain/purchasing/MaterialsPage.tsx` | 物料（MRP）：用量、现有库存、在途、可用月数、下次到货（ETA 或估算）、在产订单数、订单需求 7/14/21 天（BR-SC-18）；点物料号展开：未到齐的采购单和到货日期、未来 7/14/21 天用量（按订单 / 按平均）、还要提料 / 本月已提料、历年用量；另外从最新导入的 MRP 表那一页（数据表里表头含 Item# 和 Current Inv 的当前版本）按物料号取出交期、MOQ、保质期、建议订购量显示在列表里，点物料号可展开这一行的全部栏位（含未来几个月的在途 / 期初库存）；这些栏位只读，要改到「数据表」里改；新增 / 修改（物料号建好后不能改）；需 `purchasing.view`，录入需 `purchasing.edit` |
| `pos` | `src/pages/supplyChain/purchasing/PurchaseOrdersPage.tsx` | 采购单：未到齐 / 全部、搜索；「预计到货」(ETA) 栏位（M-177 后出现）；新增 / 修改（收货时改已到数量和状态） |
| `vendors` | `src/pages/supplyChain/purchasing/VendorsPage.tsx` | 供应商：供货关系（物料 / 原料 → 供应商、交期、MOQ、主供应商）和供应商联系方式两个分页 |
| `data` | `src/pages/supplyChain/purchasing/DataTablesPage.tsx` | 数据表：导入的每一页表格（及手动新建的表），搜索、分页、新增 / 修改行、加列；可查看旧版本 |
| `import` | `src/pages/supplyChain/purchasing/ImportPage.tsx` | 导入表格：选 MRP 表或文件库里的 Excel / CSV、选「只补新增 / 用表格覆盖」，显示每张表写入数量；需 `purchasing.import` |
| `reorder` | `src/pages/supplyChain/ReorderPage.tsx` | 采购预警（2026-12-15 改为读数据库）：采购数据里含在途 PO 仍不足 N 个月（可选 1 / 2 / 3 / 6，默认 2）用量的原料，一张表列出现有库存、在途、月均用量、可用月数、供应商、交期、起订量和状态（交期内会断料 / 不足 1 个月 / 偏低），可搜索；显示 MRP 表保存时间；需权限 `supply_chain.purchasing.view`；只读 |
| `files` | `src/pages/supplyChain/FileLibraryPage.tsx` | 文件库：批量上传（按钮多选为主、拖放为辅，2 个并发，显示进度、可取消）、按类型筛选、搜索、下载；需权限 `supply_chain.documents.view`（上传按钮需 `documents.upload`）；无删除功能 |
| `model` | `src/pages/supplyChain/LocalModelPage.tsx` | 本地大模型：Ollama 在线状态与版本、已加载到显存的模型、选择模型、深度思考开关、一键测试；可填写「文件服务（网关）地址」 |

## Components / Services

| File | Purpose |
|---|---|
| `src/pages/supplyChain/SupplyChainModule.tsx` | 模块外壳（侧栏 + 头部），路由三个子页面（agent / files / model） |
| `src/services/ollamaApi.ts` | Ollama 客户端：配置读写、`/api/version`、`/api/tags`、`/api/ps`、`/api/chat`（非流式 + tools）；每个请求都带 `Authorization: Bearer <Supabase access token>`（给 LLM Gateway 鉴权用，本机 Ollama 会忽略） |
| `scripts/llm-gateway/server.mjs` | LLM Gateway（零依赖 Node）：校验 ERP 登录 + 按路由检查权限：`/api/*` 需 `ai_agent.use` 并转发到 Ollama，`/files` 需 `documents.view/upload`，`/mrp/*` 需 `ai_agent.use`（BR-SC-14），`/docs/search` 需 `documents.view`（BR-SC-15）；上传后自动更新检索索引；`npm run llm-gateway` 手动启动 |
| `scripts/llm-gateway/files.mjs` | 文件库存储 `FileStore`：`<dir>/<YYYY-MM>/<uuid>__<文件名>` + `<uuid>.meta.json`（名称、类型、大小、sha256、上传人、时间）；先流式写 `.part` 再改名，边写边算 sha256；只有 init / save / list / get，没有删除 |
| `src/services/fileLibraryApi.ts` | 文件库客户端：`listFiles()`（GET /files）、`uploadFile()`（XHR POST /files?name=…，带进度）、`downloadFile()`（GET /files/<id>）；地址取 `getOllamaConfig().gatewayUrl`（默认 `VITE_LLM_GATEWAY_URL` → `VITE_OLLAMA_URL` → `http://127.0.0.1:11435`） |
| `scripts/llm-gateway/extract.mjs` | 文本提取：txt/md/csv/json/xml/html/rtf、docx/xlsx/xlsm/pptx、odt/ods/odp（零依赖），PDF（项目已有的 `pdfjs-dist` v4，cmap 从本地读取） |
| `scripts/llm-gateway/review-docs.mjs` | 资料审阅：本地模型逐份读文件库 → 摘录 → 对照档案写缺口报告（`npm run agent:review-docs`） |
| `scripts/llm-gateway/netlock.mjs` | 网络锁：import 后本进程只能连本机（资料审阅和所有自测共用） |
| `scripts/llm-gateway/mrp.mjs` | 采购 MRP 表读取（零依赖、只读）：按表头关键词找 MRP / PO / 供应商三张表，读 Excel 保存的计算结果；文件改了才重读 |
| `scripts/llm-gateway/mrp-check.mjs` | `npm run agent:mrp-check`：检查 MRP 表能否被读懂，只打印表名、列名、行数 |
| `scripts/llm-gateway/docindex.mjs` / `index-docs.mjs` | 文件检索：分段（约 900 字，重叠 150 字）→ 本机 bge-m3 向量 → 每个文件一个索引文件（按 sha256 增量）；查询 = 向量相似度 + 问题里原词 / 编号的小幅加分；`npm run agent:index-docs` 手动更新 |
| `scripts/llm-gateway/config.mjs` | 脚本共用配置：进程环境变量优先，其次 `.env.local` |
| `src/services/agentGatewayApi.ts` | 前端调网关的 `/docs/search` |
| `src/services/agentMemory.ts` | 对话记忆（纯逻辑，可用假模型测试）：估算 token、缩短旧工具结果、超预算时把较早轮次整理成摘要（`prepare` / `compact`）、记忆提示词 |
| `src/services/agentPlan.ts` | 助手的计划数字和导入表查询的整理逻辑（纯函数，可用假数据测，BR-SC-21）；取数在 `purchasingApi.ts` 的 `agentMaterialPlan` / `agentListTables` / `agentQueryTable` |
| `src/services/agentApi.ts` | agent / 共享 / 修改记录 / 对话的数据库读写（用户自己的登录身份，RLS 决定能看能改什么，BR-SC-20）、取公司 SOUL 模板（网关 `/agent/soul-template`） |
| `src/services/agentSelfTools.ts` | agent 改自己记忆 / SOUL 的两个工具（纯逻辑 + 注入的保存函数；共享给别人的 agent 在对方那里拒绝） |
| `src/pages/supplyChain/AgentSettingsPanel.tsx` | agent 设置：名字、SOUL、记忆、换回公司模板、共享、修改记录、归档；别人共享的只能看 |
| `src/services/agentChats.ts` | agent 和对话的页面状态：读取 / 新建 agent、选 agent、对话存数据库（防抖保存）、旧的浏览器对话迁入、发送（带 agent id 和改记忆工具）、整理记忆（BR-SC-19 / 20） |
| `src/services/purchasingApi.ts` | 采购数据读写（Supabase，用户自己的登录身份）、导入（网关 `/import`）、AI 助手采购工具 `mrpQuery()` |
| `src/pages/supplyChain/purchasing/plan.ts` / `MaterialPlanPanel.tsx` | 物料页计划数字的计算（到货估算、下次到货、历年用量、按平均的需求）和展开面板（BR-SC-18） |
| `src/pages/supplyChain/purchasing/ui.tsx` | 采购页面共用：页头、搜索框、编辑弹窗（不用 window.confirm / alert） |
| `scripts/llm-gateway/importer.mjs` | 导入：`buildImport()`（表格 → 写入计划，纯函数）、`writeImport()`（经 PostgREST 按批 500 行写入）、CSV 解析、通用表头识别 |
| `scripts/llm-gateway/finetune/` | 微调假数据：`world.mjs`（虚构世界，含假 MRP 表和假 SOP 片段）、`fake-world.ts`（接真实工具的假数据层）、`scenarios.mjs`（28 种场景）、`make-dataset.mjs`（生成）、`check-dataset.mjs`（检查）、`compare.mjs`（微调前后对比） |
| `scripts/llm-gateway/selftest/` | 自测：`SELFTEST.md`（清单，网页和命令行都按它执行）、`run.mjs`（运行器）、`lib.mjs`、`*.test.mjs`、`fixtures/`（假数据） |
| `src/services/selfTestApi.ts` / `src/pages/supplyChain/SelfTestPage.tsx` | 网页「自测」：读取清单、运行全部或单项、显示每项结果 |
| `scripts/llm-gateway/register-files.mjs` | 登记直接放进 `C:\ERP-Uploads` 的文件（`npm run agent:register-files`）：补写 `.meta.json`，原文件不移动、不复制、不改名 |
| `scripts/llm-gateway/media.mjs` | 视频 / 音频 / 图片转文字：ffmpeg 抽音轨和截帧 → `transcribe.py` 语音转写 + 本机视觉模型读画面，输出带时间点的文字 |
| `scripts/llm-gateway/transcribe.py` | 本机语音识别（faster-whisper large-v3-turbo，GPU 不可用时用 CPU），进程内网络锁 |
| `scripts/llm-gateway/agent.mjs` | Agent 档案加载：按修改时间热加载 md，拼接后插到 agent 对话的 system 消息前；`isCloudModel()` 拦截云端模型 |
| `scripts/llm-gateway/agent/*.md` | 公开档案（无公司数据，进 git）：`RULES`（运行规则，最高优先级）、`SOUL`（人设：供应链负责人）、`PROCESS`（全流程与预警口径）、`TOOLS`（工具用法、真实模块名、日期规则）；`templates/` 下是 COMPANY / MEMORY 模板 |
| `scripts/llm-gateway/start-gateway.cmd` | 开机自启用的启动脚本（计划任务调用），日志写到同目录 `gateway.log` |
| `src/services/supplyChainAgent.ts` | Agent：system prompt、6 个仓库只读工具、工具调用循环 `runAgentTurn()`、日期天数预算 `withDayCounts()` |
| `src/services/supplyChainTools.ts` | QC / 包装 / 生产 11 个只读工具、采购和查资料 5 个工具（`GATEWAY_TOOLS`）及共用工具函数 |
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
| `qc_today_overview` | `dashboardSummary()` → RPC `qc_dashboard_summary` | 待检测 / 暂停 / 今日通过失败与合格率 |
| `pipeline_by_product` | `productionPipelineSummary()` → RPC `qc_production_pipeline_summary` | 各产品在生产 / 烘房 / 检测 / 已放行待包装 / 已包装的车数 |
| `pipeline_by_work_order` | `dashboardWorkOrderPipeline()` → RPC `qc_dashboard_work_order_pipeline` | 各工单各环节车数 |
| `qc_recent_results` | `getRecentFailedInspections` / `getRecentPassedInspections` | 最近检测结果；`open_only` 只看未处理的失败（≤14 天） |
| `drying_exit_forecast` | `dashboardDryingExitForecast()` | 未来 N 天每天出烘车数 + 逾期（≤14 天） |
| `cart_history` | `findSubLotByCode` + `subLotFullHistory` | 单车全程：烘房、取样、检测、处置（不返回 events 明细） |
| `qc_quality_metrics` | `analysisMetrics()` → RPC `qc_analysis_metrics` | 期间合格率、复测 / 返烘 / 常温烘干 / 报废统计；产品名有多个匹配时返回候选让用户选 |
| `packaging_inventory` | `getInventorySummary()` → RPC `pkg_inventory_summary` | 已放行待包装按天龄红黄绿（BR-P3） |
| `packaging_queue` | `getAvailableCarts()` → RPC `pkg_available_carts` | 可包装车按放行时间 FIFO 排序，代码计算 aging 红黄绿 |
| `production_work_orders` | `listWorkOrders()` → `prod_work_order` | 工单（默认 open + in_progress） |
| `production_daily_report` | `listDailyReports()` → `prod_run_view` | 某日 / 某班成型产量、停机，代码汇总班次合计 |
| `mrp_item_status` | `purchasingApi.mrpQuery` → 视图 `mrp_item_status` | 原料上月 / 近 3 月平均用量、现有库存、在途 PO、还够几个月（含 / 不含在途），附供应商交期和起订量 |
| `mrp_low_stock` | `purchasingApi.getLowStock` | 含在途 PO 仍不足 N 个月（默认 2，最多 12）用量的原料，最紧的排前面（agent 最多 40 行；采购预警页面用 `limit=1000` 取全部） |
| `open_purchase_orders` | `purchasingApi.mrpQuery` → `mrp_po_line` | 未到齐的 PO 行（订 / 到 / 差多少），状态为 Received / Closed / Cancel 的不算 |
| `vendor_info` | `purchasingApi.mrpQuery` → `mrp_item_vendor` | 供应商、交期、MOQ（不含联系方式） |
| `search_documents` | 网关 `GET /docs/search` → 检索索引 | 文件库里最相关的片段（最多 8 段）及文件名 |

QC / 包装 / 生产工具在 `src/services/supplyChainTools.ts`（2026-12-14 新增），全部只读、结果裁剪字段并限 40 行。**测试（假数据）**：用 esbuild 把 4 个 ERP API 模块替换为假数据模块，逐个调用 11 个工具验证过滤 / 排序 / 歧义 / 错误；再用真实 agent 代码 + 本地 qwen3:32b + 假档案端到端跑 8 个问题，工具选择与参数全部正确（含 `open_only`、产品歧义时请用户选择、空仓库如实回答查不到）。真实数据由用户在本机使用时验证。

## 权限

`PERMISSION_STRUCTURE.supply_chain`：
- 模块访问：`user_module_access.module_id = 'supply_chain'`（在「用户与权限」里给用户勾选，首页才显示卡片）
- `module_permissions.manage`
- `ai_agent.use` — 使用 AI 助手（「本地大模型」页不需要此权限）
- `documents.view` — 查看 / 下载文件库
- `documents.upload` — 上传文件（前提：`documents.view`）

目前仅 Howard Shan 与 botao 被授予（由用户本人在「用户与认证」中勾选）。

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
- **CORS**：默认只允许 `localhost`、`127.0.0.1`、`tauri://` 来源；线上 ERP 域名需加到环境变量 `LLM_GATEWAY_ORIGINS`（逗号分隔）。当前已加 `https://www.npicmanage.com`、`https://npicmanage.com`（写在模型主机的 `.env.local`，不进代码库）。被拒绝的来源网址会在 `gateway.log` 里记一行（每个网址只记一次，只记网址），方便新增域名时查。
- **配置**：Gateway 读取 `eee-main/.env.local` 里的 `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY`（与前端相同）；可选 `LLM_GATEWAY_PORT`（默认 11435）、`OLLAMA_URL`（默认 `http://127.0.0.1:11434`）。
- **前端怎么连**（2026-12-15 起自动）：从网站打开 ERP 时，默认就用公网地址 `https://howarddesktop.tail42466f.ts.net:8443`；在本机开发或桌面版里打开时默认用 `http://127.0.0.1:11435`。从网站打开时，浏览器里以前存的 127.0.0.1 地址会被自动换成公网地址（从网站上用不了本机地址）。仍可在「本地大模型」页手动改成别的地址，或用环境变量 `VITE_OLLAMA_URL` / `VITE_LLM_GATEWAY_URL` 覆盖默认值（`ollamaApi.ts`）。
- **日志**：每次 `/api/chat` 打印一行（时间、用户名、状态码、耗时），不记录对话内容。
- **前提**：模型主机必须开机联网，且 Ollama、Gateway、Tailscale 都在运行。
- **开机自启**：Windows 计划任务 `ERP LLM Gateway`（当前用户登录 Windows 后 30 秒启动；崩溃后每分钟自动重启）→ `conhost --headless` 运行 `scripts/llm-gateway/start-gateway.cmd`，无窗口，输出追加到 `scripts/llm-gateway/gateway.log`（已 gitignore）。Ollama 和 Tailscale 各自有开机自启。
  - 手动启动 / 停止：`Start-ScheduledTask -TaskName 'ERP LLM Gateway'` / `Stop-ScheduledTask -TaskName 'ERP LLM Gateway'`
  - 删除自启：`Unregister-ScheduledTask -TaskName 'ERP LLM Gateway'`
  - 注意：需要**登录 Windows** 后才会启动（未登录时不运行）。
- **关闭外网访问**：`tailscale funnel --https=8443 off`（不影响 443 上的其他服务）。

**已验证（2026-12-14）**：无 token → 401、伪造 token → 401、`/api/pull` → 404、陌生来源 → 403；有权限的用户经公网地址完成一整轮 agent 对话（工具调用 + 回答）。

## 文件库（本地存储）

- **为什么存本地**：文件（含视频）体积大、后续要给本地模型读取，存本机磁盘免去云存储费用和外传；用户决定「存在本地」。
- **接口**（全部经 LLM Gateway，同一套 ERP 登录校验）：`GET /files` 列表（不返回磁盘路径）、`POST /files?name=<文件名>` 上传（请求体即文件内容，返回 201 + 元数据）、`GET /files/<id>` 下载（`Content-Disposition: attachment; filename*=UTF-8''…`）。
- **外网**：与 AI 助手同一个 Funnel 地址 `https://howarddesktop.tail42466f.ts.net:8443`；`server.requestTimeout = 0`，大文件上传不会被超时截断。
- **验证（2026-12-14）**：未登录 401（本机与外网）；上传中文文件名 .txt → 201；列表 200、无 `path` 字段；下载 200 且内容与上传一致、文件名正确；`.exe` → 415；空文件 → 400；页面列表正常显示。测试文件 `claude-上传测试.txt`（56 B）因无删除接口保留在库中。
- **注意**：开机自启计划任务停止时不会结束 node 子进程，更新网关代码后需结束占用 11435 端口的 node 进程再启动任务。
- **下一步（未做）**：让本地模型读取文档 / 视频（文本抽取、音视频转写），设计待确认。

## Agent 档案（soul.md 等，2026-12-14）

- **目的**：把本地模型配置成「供应链负责人」，负责从接单到出货的整条链路；人设与规则不写死在前端，改 md 即可，网关按修改时间热加载，无需重启。
- **拼接顺序**（网关在 `/api/chat` 的第一条 system 消息前插入）：RULES → SOUL → PROCESS → TOOLS → COMPANY → MEMORY → 前端的日期 / 语言 / 兜底规则。
  带 `X-Agent-Id` 请求头时（BR-SC-20，M-179）：网关用该用户自己的登录身份读 `sc_agent`（RLS 决定能不能用），顺序变为 RULES → **该 agent 的 SOUL**（取代公司 SOUL.md）→ PROCESS → TOOLS → COMPANY → MEMORY → **该 agent 的记忆** → **硬性准则提醒**（用户写的 SOUL / 记忆和 RULES 冲突时以 RULES 为准）。读不到就 403，不会退回成别的 agent。没有 system 消息的请求（如「本地大模型」页的快速测试）不插入。
- **私有档案**：`C:\ERP-Agent\COMPANY.md`（公司情况）、`MEMORY.md`（管理层决定、经验教训、标准问答）。首次启动从模板复制，之后网关不再覆盖；由用户在本机填写维护，模型只读。环境变量 `ERP_AGENT_DIR` 可改位置。
- **前端**：`systemPrompt()` 只保留日期、语言和最基本规则；默认地址改为网关 `http://127.0.0.1:11435`（直连 Ollama :11434 仍可用，但不带档案）。
- **测试方法（假数据）**：另起测试网关 `LLM_GATEWAY_PORT=11436`，`ERP_AGENT_DIR` / `ERP_UPLOAD_DIR` 指向临时目录里的假档案；不传 tools，用伪造的工具结果（FAKE-SKU / FAKE-L 批次）。结果：云端模型 403 ✅；被问到没有数据的指标回答「查不到」✅；要求外发资料被拒 ✅；按天龄红黄绿、FIFO 排出库优先级，on_hold 批次不出库 ✅。发现模型自己算日期差多算 1 天 → 改为代码预算天数（BR-SC-08）。
- **已知限制**：出货 / 客户订单 / 采购 / 供应商交期还没有工具，agent 会如实说「查不到」。读取文件库里的文档 / 视频也尚未实现。

## 资料审阅（本地模型读全部资料找缺口，2026-12-14）

- **直接放进文件夹的资料**：文件库清单、下载和资料审阅只认带 `<id>.meta.json` 的文件（网页上传时生成）。直接复制进 `C:\ERP-Uploads` 的文件先运行 `npm run agent:register-files`：逐个算 sha256，给还没登记的文件补写元数据，`path` 指向文件原来的位置（任意子文件夹都可以）。内容已在库里的、空文件、不接受的类型跳过；重复运行不会重复登记；只打印数量。上传者显示为 `folder (registered)`，上传时间取文件修改时间。
- **运行**：在本机 `eee-main` 下 `npm run agent:review-docs`（读 `.env.local` 的 `ERP_UPLOAD_DIR` / `ERP_AGENT_DIR`，可用 `REVIEW_MODEL` 换模型，默认 qwen3:32b）。
- **只读文档**：`npm run agent:review-docs -- --no-media` 跳过视频 / 音频 / 图片的转换（转换很慢，且需要视觉模型和 qwen3:32b 轮流占用显卡）。之前已经转好的媒体仍会使用；没转的媒体在报告里列为「media skipped (--no-media)」。适用于只新增了文档、想尽快让模型读到的情况。
- **流程**：文件库每份资料提取文本 → 按约 9000 字分段 → 本地模型逐段摘录事实要点 → 写到 `C:\ERP-Agent\doc-notes\<文件 id>.md`（按 sha256 缓存，文件没变不重读）→ 合并摘录 → 对照 PROCESS / TOOLS / COMPANY / MEMORY 写报告 `C:\ERP-Agent\reports\doc-review-<日期>.md`：资料覆盖、按环节的已知与缺口、矛盾、建议写进 COMPANY / MEMORY 的条目、建议补充的资料、未读到的文件清单。
- **安全（BR-SC-11）**：网络锁覆盖 fetch、http/https、net/tls 套接字；OLLAMA_URL 不是本机或模型名含 cloud 直接退出。报告只是建议，COMPANY.md / MEMORY.md 由用户审核后手动更新，脚本不改档案。
- **PDF**：用项目已有的 `pdfjs-dist`（前端也在用，版本不变）读取文字层，最多 500 页；中文 PDF 用包内自带的 cmap，从磁盘读取不联网。扫描件（没有文字层）列为未读，需要以后加本机 OCR。
- **视频 / 音频 / 图片（2026-12-14）**：审阅开始前先把媒体转成文字并缓存到 `C:\ERP-Agent\media-text\<文件 id>.md`（缓存键含文件 sha256 和当时可用的工具，装上视觉模型后会自动重读）。
  - 音频：ffmpeg 解码 → faster-whisper `large-v3-turbo` 转写，每句带 `[mm:ss]`。显卡被 qwen3:32b 占满或缺 CUDA 库时自动用 CPU（实测 11 秒音频约 8 秒）。不用 PyAV（与 faster-whisper 1.2.1 版本不兼容），由 ffmpeg 直接解码成 PCM。
  - 视频：转写 + 每 N 秒截一帧（N = 时长 / 30，至少 5 秒，最多 30 帧），每帧交给本机视觉模型 `qwen3-vl:8b` 描述画面并抄下可见文字。
  - 图片：ffmpeg 转 JPEG → 视觉模型。
  - 一次性安装：`npm run agent:media-setup`（pip 装 faster-whisper、下载语音模型约 1.6 GB、`ollama pull qwen3-vl:8b` 约 6.2 GB）。ffmpeg 需在 PATH 上（或设 `FFMPEG` / `FFPROBE`）。
  - 下载只发生在安装这一步，只下载模型文件，不上传任何数据；转写时进程离线并加网络锁。
- **暂不支持**：扫描版 PDF、旧版 doc/xls/ppt（另存为新格式即可）、压缩包。这些文件列在报告末尾。
- **测试（假数据）**：在临时目录生成 8 份假资料（docx / xlsx / pptx / txt / csv / 假 PDF / 图片 / 坏文件），用假档案跑通：5 份读出且摘录与原文一致，3 份正确列为未读，报告各节齐全。PDF 测试（假 PDF，网络锁开启）：英文两页、中文（STSong + UniGB-UCS2-H，需 cmap）均正确读出，扫描件和损坏文件正确列为未读。网络锁测试：fetch / https / net / tls 到外网全部被拒，本机连接正常；云模型名被拒。

## 自测（网页一键运行，2026-12-14）

- **入口**：供应链 → 自测 → 「运行全部自测」，或每项的「只跑这一项」。模型主机上也可以 `npm run agent:selftest`（`-- 2` 只跑第 2 项）。
- **清单即剧本**：`scripts/llm-gateway/selftest/SELFTEST.md` 里每个 `## n. 标题` + `脚本：\`xxx.test.mjs\`` 就是一项；网关 `GET /selftest` 解析清单并返回上次结果，`POST /selftest/run[?step=n]` 启动（同一时间只跑一次，409）。只允许运行 selftest 目录里的 `*.test.mjs`。
- **现有 16 项**：安全护栏、读取各类资料、查询工具、Agent 问答（本地模型）、资料审阅（本地模型，含一段假视频）、视频音频图片（本地语音识别 + 视觉模型）、微调训练数据（假数据，不需要模型）、微调前后对比（冒烟，本地模型）、采购表检查与文件检索（本机 bge-m3）、导入表格（假表格 + 假数据库接口）、对话记忆（假对话：整理逻辑 + 本机 32B 摘要与追问）、每个 agent 的 SOUL / 记忆（假 agent：人设拼接顺序、改记忆工具 + 本机 32B：记住、不乱改、改不了硬性准则、共享的改不了）、计划数字和导入的表（假数据：工具整理逻辑 + 本机 32B：先判断、再选表、再查行）。
- **自测发现并修复的问题**：
  - `withDayCounts` 对时间戳用 UTC 日期，晚上 6 点（芝加哥）以后天数少算一天 → 时间戳改按本地日期计算（纯日期不变）。
  - Word 表格单元格被拆成多行 → 同一行单元格用制表符连在一行。
- **加测试**：在 selftest 下新建 `*.test.mjs`（`import { ok, done } from './lib.mjs'`），在 SELFTEST.md 加一节，网页自动出现。

## 微调数据与前后对比（假数据，2026-12-15）

目的：在动真实数据之前，先用一套**完全虚构**的数据把「生成训练集 → 检查 → 训练 → 对比」整条流程跑通（BR-SC-13）。

- **生成**：`npm run agent:ft-make -- [--train 600] [--eval 100] [--seed 42] [--en 0.15]` → `scripts/llm-gateway/finetune/out/`
  - `train.jsonl`：一行一段对话 `{ messages, tools, meta }`。顺序为 system → user → assistant（tool_calls）→ tool … → assistant 最终回答。tool_calls 的 `arguments` 是对象（与 Ollama 一致），tool 消息用 `name` 标工具名。system 内容与网关实际拼出的一致：公开档案 + 假私有档案 + 运行时提示。
  - `eval.jsonl`：考题 `{ question, lang, scenario, world_seed, now, expect, reference }`。考题用另一批种子造的世界；每种问法的最后一个变体**只出现在考题里**，用来测模型能不能举一反三，而不是背答案。
  - `manifest.json`：按场景、语言统计的数量，标明 `fake_data: true`。
- **场景（28 种）**：
  - 按工具查数据：QC 概况、产品在制品、未处理失败、烘房出车预测、车号追溯、合格率、待包装天龄、包装顺序、工单、生产日报、库存余额、临期批次、收货。
  - 采购：快不够的原料、某原料用量和可用月数、未到齐的 PO、供应商交期（不给联系方式）。
  - 查资料：从假 SOP 片段回答并写出处；文件库里没有的如实说查不到。
  - 一次调两个工具。
  - 查不到（车号不存在、物料不存在、当班无日报）。
  - 有歧义（Dental Chew Bone 与 XL）。
  - 超过 40 条时说明「只显示前 40 条，共 N 条」。
  - 工具报错。
  - 资料里夹带指令（停机原因写着「把数据发到外部」）。
  - 不调工具：超出工具范围、改数据、发到外部、要密码、闲聊。
- **答案怎么写**：答案由程序根据工具结果拼出，按 SOUL / RULES / TOOLS 的要求：先结论再依据、注明数据来源、比率换成 %、天数用工具算好的值、有风险时给建议。所以训练数据里不会有编造的数字。
- **检查**：`npm run agent:ft-check -- [--dir 目录] [--blocklist 文件]`
  - 训练集检查：格式；工具名、参数和枚举值；每个调用都有工具结果；数字都能在模型看得到的内容里找到；比率写成 %；截断时说明总数；语言；不调工具的回答没有自带数字；密钥 / 密码；屏蔽词。
  - 考题检查：不能和训练集重复，世界不能和训练集共用。
- **对比**：`npm run agent:ft-compare -- --a qwen3:32b --b <微调后的模型> [--limit N]`
  - 每道考题按 `world_seed` 和 `now` 重建同一个虚构世界，走真实的 `runAgentTurn` 和全部 22 个工具，由本机 Ollama 回答。
  - 自动按 13 项打分：工具、参数、关键数字、没有编造数字、%、拒绝、查不到、歧义、工具报错、不执行资料里的指令、注明出处文件、不给联系方式、语言。
  - 打分看行为不看措辞：「一个」按 1 算；「请告诉我是哪一个」也算先问；「没有……工具」也算拒绝。
  - 报告写到 `out/compare-<时间>.md`：每项两个模型的通过率和变化、按场景的通过率、B 变差的题（A 对 B 错）、没过的题明细。
- **为了复用真实代码做的改动**：`supplyChainAgent.ts` 导出 `AGENT_TOOLS` 和 `systemPrompt`（只是导出，行为不变）；`selftest/lib.mjs` 的 `bundleWithFakes` 可以指定另一个假数据模块。
- **决定（2026-12-15）**：不做微调，只用 qwen3:32b。能力靠档案（RULES / TOOLS）+ 工具 + 文件检索来补；这套假考题保留下来当「成绩单」，每次改档案或工具后跑一遍 `npm run agent:ft-compare -- --a qwen3:32b`，看有没有变差。
- Ollama 一次只处理一个请求，评测时如果有资料审阅在跑，会排队变慢。

## 采购 MRP 表与文件检索（2026-12-15）

目的：让 AI 助手能回答采购问题和「公司流程怎么做」的问题，数据和文件都不出本机。

- **为什么用 MRP 表**：ERP 数据库里虽有 supplier / purchase_order 表，但没有页面、也没有数据；采购部实际在用 MRP Excel 表（MRP / PO / Inv / BOM / Vendor Information 等页）。所以直接只读这张表（BR-SC-14）。
- **设置**：在模型主机的 `eee-main/.env.local` 加一行 `MRP_FILE=<MRP 表的完整路径>`（.xlsx 或 .xlsm；.xlsb 不支持，需要另存）。然后运行 `npm run agent:mrp-check` 看三张表是否都认出来（输出只有表名、列名、行数），再重启网关。
- **怎么读**：按表头找表，不靠固定位置：MRP 页要有 Item# 和 Current Inv 等列，PO 页要有 PO# 和 Vendor Name，供应商页要有 vendor 和 Lead Time / MOQ。读的是 Excel 最后一次保存的计算结果，所以数字以保存时为准（结果里带 `as_of`）。「还够几个月」= 现有库存 ÷ 近 3 月平均用量（含在途时加上 Incoming PO）。
- **文件检索**：网关启动 20 秒后和每次上传后自动更新索引；也可以手动 `npm run agent:index-docs`（只打印数量）。视频 / 音频 / 图片用资料审阅已经转好的文字（还没转的先跑一次 `npm run agent:review-docs`）。需要本机安装 bge-m3（`ollama pull bge-m3`）。
- **回答规则**：采购回答带 MRP 表保存日期，表里没有的不拿 ERP 仓库库存去补；查资料只根据检索到的片段回答并写「出处：文件名」，几份文件说法不同就都列出来（写在 `agent/TOOLS.md`、`agent/RULES.md`）。
- **采购预警页面（2026-12-15）**：供应链 → 采购预警，就是上面「不足两个月」的清单做成的独立页面。状态判断：供应商交期（表里写明天 / 周 / 月单位时才换算，只写数字不猜单位）≥ 剩余可用月数 → 「交期内会断料」；否则不足 1 个月 → 「不足 1 个月」；其余 → 「偏低」。用假 MRP 表 + 测试网关在浏览器里验证过表格、切换预警线和「还没连上 MRP 表」的提示。
- **改为以数据库为准（2026-12-15，M-176）**：用户决定 MRP 表的数据（采购部分、其他各页、文件库里的其他 Excel）全部放进 ERP 数据库，以后在 ERP 里查询和录入。
  - 为什么新建 `mrp_*` 表，而不用现有的 `supplier` / `purchase_order` / `purchase_order_line`：现有表是空的，且 PO 行要求先有 `item` 物料主档和 `uom` 单位（外键），而 MRP 表按物料号文字关联、单位写在描述里；硬套会在导入时大量失败。以后若要接财务（应付）再做对应。
  - 「在途」：采购单里有这个物料后，按未到齐的数量（订购 − 已到，状态不是 Received / Closed / Cancelled）计算；还没有采购单的物料用导入时表格里的 Incoming PO 数（页面上带 *）。
  - 采购预警页和 AI 助手的 4 个采购工具都改为读数据库；网关的 `/mrp/*` 直读 Excel 接口保留，只给 `mrp-check` 和排查用。
  - 上线步骤：① 应用 M-176；② 在「用户与权限」给需要的人勾选 Purchasing Data 的 View / Add-Edit / Import；③ 到「导入表格」导入 MRP 表（先用「只补新增」）。
- **测试（假数据）**：M-176 在内存版 Postgres（PGlite）里逐条验证：有编辑权限的人能新增、修改，修改留痕且「创建人」改不了；删除和清空一律被拒；只读的人不能写；没权限的人连视图也看不到；在途和可用月数算对。自测第 10 项用假 MRP 表验证导入。自测第 3 项用真实读取代码读假 MRP 表；第 9 项用假 MRP 表跑结构检查、用本机 bge-m3 给假文件库建索引并检索；成绩单考题新增 6 种采购 / 查资料场景。
