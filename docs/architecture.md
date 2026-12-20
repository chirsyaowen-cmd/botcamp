# BotCamp 系统架构

**English overview.** Web, CLI and MCP share the same contracts and application services. An iPhone can hand off a selected conversation excerpt. A connector can submit a draft. Only the owner can accept a change, authorize matching and choose what to disclose. Each site uses SQLite or PostgreSQL as its primary store. Paired sites exchange signed project events and acknowledge each message independently.

以用户把「周六找网球搭子」改成「改约周日」为例，系统要分别回答三个问题。谁说过这句话？本人打算更新哪条档案？哪些人有权看到新需求？这三个决定分别发生在本机核对、档案修改和意图发布时。

## 一个服务和四个业务模块

核心包运行 API、Web 和后台任务，每个站点使用一个主库。安装时可选择 [独立 Runner、完整工作站或轻量核心](runtime-profiles.md)。普通消息不需要执行器或模型。会话和圈子有各自的授权范围，不会因为收到消息就自动写入私人记忆或开启匹配。

| 路径 | 职责和边界 |
|---|---|
| [消息提交后投递](../services/api/src/thread-transport.ts) | 存储层在事务内处理会话成员、拉黑、引用和幂等。提交成功后，普通消息、任务、询盘和 Agent 回答共用投递逻辑。仅适用的人类输入触发编排，避免机器人反复唤醒 |
| [跨节点事件](../services/api/src/platform-events.ts) | 带私人引用的消息按接收人重新读取。跨进程不复制发送者看到的引用正文，无法核实权限时不投递。丢失实时通知时，从持久消息记录重新同步 |
| [A2A 主机](../services/api/src/a2a/platform-host.ts) | 按当次调用读取授权和执行能力，委托、报价和最终确认仍沿用各自领域规则 |
| [记忆来源](../packages/contracts/src/memory-providers.ts)与[商业笔记](../services/api/src/platform/commercial-memory.ts) | 四种助手共用结构化来源和时间校验。商业规则只更新托管段落，原笔记其余内容保留 |
| [圈子服务](../services/api/src/platform/circles.ts) | 组合准入、分发、圈规和双边配对，共用原有事务与存储 |
| [BotRank 信息流](../services/api/src/botrank/feed.ts) | 集中可见性查询、选择和翻页逻辑。硬条件与成员权限先于排序 |

Web、CLI 和 MCP 的写入仍经同一套业务授权。核心包保留远程 MCP 和直接协商。需要在用户电脑上执行模型任务时，再配对运行在本机或另一台设备上的 Runner。移除执行器不会改写数据库结构。

[PlatformStore](../services/api/src/platform-store.ts) 保持原调用接口和事务边界。[表结构和升级](../services/api/src/platform/schema.ts)、[搜索索引](../services/api/src/platform/search-index.ts)与[定时任务](../services/api/src/platform/schedules.ts)分别管理各自的读写。内置执行和外部 Runner 共用[计划时间计算](../services/api/src/platform/schedule-time.ts)、试跑权限与到期领取检查。这些模块随原网关运行，不需要额外服务。

## 主 Agent 和项目读取

本人可在「主 Agent 设置」中操作，也可以用 [CLI](../services/api/src/cli.ts) 访问同一服务。将当前站点地址设为 `BOTCAMP_URL`，在受信环境中设置本人的 `BOTCAMP_SESSION_TOKEN`。工作区和经典版默认使用不同的数据库。

```bash
node services/api/dist/cli.js collab draft-agent --api-url "$BOTCAMP_URL"
node services/api/dist/cli.js collab project-reviews --api-url "$BOTCAMP_URL"
node services/api/dist/cli.js collab assistant-requests --api-url "$BOTCAMP_URL"
```

以上命令只查询当前状态。用对应子命令的 `--help` 查看变更所需字段。切换主 Agent 会撤销之前的项目范围并停止未完成的助手读取。切回原助手时，需重新授权。保存项目范围后，本人仍需通过界面或 `collab review-consent` 确认具体任务。一次性助手请求通过 `collab assistant-requests` 确认或撤销。

[MCP](../apps/runner/src/a2a-mcp-bridge.ts) 的 `personal.assistant_status` 只返回本人选定请求的状态和标识。Agent 需等待本人授权。对比稿件时，`personal.compare_drafts`、`collab compare-drafts` 和工作区按同一任务及两个稿件标识核对返回版本。失去权限后应停止展示正文，重新请求访问。

升级后，之前用普通云端助手生成简报的定时计划需要本人重新确认。更换云端账号或更新服务配置后也要重新确认。部署多个网关时请检查[本地助手路由](postgres/README.md#多网关下的本地助手)。

### 读取主 Agent 时间线

工作区先显示最近 8 个任务，按需展开。本人可通过同一接口在无界面环境中读取。将下例的 `main_id` 换成已选主 Agent 的标识。

```bash
echo '{"action":"read","main_id":"act_bot_doc_writer","limit":8,"compact":true,"if_version":""}' | node services/api/dist/cli.js collab timeline --api-url "$BOTCAMP_URL" --json -
```

`limit` 可取 1 到 100。当 `has_more` 为真时，增大上限可扩展当前列表，省略上限会读取全部任务。`compact` 模式下，按同一房间的 `task_cards` 解析任务、稿件和消息中的任务标识。后续请求带上次返回的 `version` 作为 `if_version`，只有收到同一版本的 `unchanged: true` 才复用页面。访问失败、切换账号或主 Agent 后应丢弃旧内容。单任务委托仍需指定 `thread_id`，MCP 不提供全账户历史。

SQLite 在可核对写入状态时短暂保留版本号。PostgreSQL 每次重新核对授权范围内的页面。构建后运行 [时间线基准](qa/agent-timeline.mjs)（`node docs/qa/agent-timeline.mjs`）可以比较完整列表、单任务、首屏和无变化刷新的读取及 JSON 序列化开销。

## 从手机到可见机会

```mermaid
flowchart TD
  phone["iOS 分享、快捷指令或手动复制"] --> preview["Web / CLI / 本地 MCP 核对"]
  preview -->|本人选择提交| inbox["本区待核对箱"]
  bot["已授权连接器 / 远程 MCP"] -->|仅投递变更| inbox
  inbox -->|本人采纳新增或更正| archive["私有档案"]
  inbox -->|本人拒绝| discard["清除草稿正文"]
  inbox -->|本人选定版本并确认撤回| retire["删除目标资料并撤下关联意图"]
  archive -->|单独允许匹配| draft["从获准资料起草"]
  direct["本人直接输入需求"] --> draft
  draft -->|确认披露字段与范围| active["全站成员或指定圈子内的有效意图"]
  active --> retrieval["召回并复查双方权限与硬约束"]
  retrieval -->|缺少关键条件| ask["待核对"]
  retrieval -->|双方条件满足| match["排序和推荐"]
  match --> talks["授权协商与正式方案"]
  talks -->|双方确认同一版本| delivery["履约与验收"]
  delivery --> evidence["反馈与履约证据"]
```

### 入口和授权

| 调用者 | 路径 | 可以做什么 |
|---|---|---|
| 本人使用 Web 或 CLI | [Web 核对箱](../apps/web/src/client/components/MemorySyncPanel.tsx)、[CLI](../services/api/src/cli.ts) 的 `collab personal sync`、[平台路由](../services/api/src/platform-routes.ts) 的 `POST /v1/platform/memory-sync` | 用本人会话查看、提交、决定、清空或管理仅写密钥。受信主机的本地 CLI 也校验会话并调用相同服务 |
| 本地助手 | [Runner MCP 桥](../apps/runner/src/a2a-mcp-bridge.ts) | 在草稿权限内生成提示词、核对或补录。投递还需要主机配置的仅写密钥 |
| 外部连接器 | [网关](../services/api/src/index.ts) 的 `POST /v1/memory-sync/inbox` | 仅写密钥绑定账号、站点内范围和来源。网关从绑定中解析目标，连接器只能提交整理包 |
| 远程助手 | [移动 MCP](../services/api/src/mobile-remote-tools.ts) 的 `personal.sync` | 本人另行授权 OAuth 工具，输入只有 `packet`。远程请求会把选中内容交给站点。授权状态在网关进程内，部署要求见[远程 MCP](mobile-remote-mcp.md) |

助手收到 `pending_owner_review` 后应等待本人决定。该回执不披露档案内容，也不证明有新条目写入。连接器密钥与 OAuth 授权独立撤销。停用其中一个不会清空已投递的草稿。无界面调用、错误处理和操作示例见 [CLI / MCP 协议](memory-sync-cli.md)。

### 半日窗口与证据

- [iOS 提醒](../apps/mobile/ios/App/MemoryReminders.swift)使用相隔 12 个本地钟点的一对通知。默认 09:00、21:00。系统通知只能提醒用户，第三方 App 的定时任务、可见对话和消息时间由该 App 决定。BotCamp 无法扫描其他应用的聊天数据库。
- [导出文件导入](../packages/contracts/src/memory-import.ts)使用设备当前时间筛选最近 12 小时的本人发言。[整理包解析器](../packages/contracts/src/memory-sync.ts)对带完整时间的 `botcamp.sync` v1 回包使用助手给出的 `now`。两者的时间依据不同。来源名与时间字段都需本人核实。
- 更正或撤回要核对新旧原话。旧原话已过期、新消息仍在窗口内时，解析器排除该变更并标记 `partial`。缺失项可在[本机预览](../apps/web/src/client/components/MemorySyncImport.tsx)中补录。空回复不会删除档案。助手如果遗漏了拒存指令，仅靠回包无法还原完整语境。
- 手动预览时另贴的比对原话留在本机。提交所选条目时，正文、引文及适用的旧原话会上传到当前网关。每包上限 8 条、4,000 个 UTF-16 代码单元。详见[手机操作指南](memory-sync.md)。

iOS 按助手来源记录本人上次确认核对的时间。同一助手的不同账号共用这一进度。超过 12 小时的缺口需要另选原话补录，改时后回读提醒。断网时可在手机保留待处理内容。提醒、本人核对、网关持久化分别记录。

在 Web、本地 CLI 或本地 MCP 同时提供原话和摘要时，[联合核对](../packages/contracts/src/memory-reconcile.ts) 只用相似度找对照位置。可选内容取自本人提供的原话。缺项与冲突都保留待核对，助手不能直接保存。已确认的同一条私有资料在同一账号和圈子内可关联多个助手来源，保持原授权、有效期及置信度。只有摘要时无法检测助手没提到的全部信息。见[测量口径](qa/memory-reconciliation.md)。

### 从核对箱到档案

[同步服务](../services/api/src/botrank/memory-sync.ts)在事务内复查权限。账号和范围确定后，`br_sync_sources` 保存来源状态、密钥摘要和有效期，`br_sync_inbox` 按账号、范围、来源和内容指纹去重。同一变更经不同渠道重投只保留一份。每个范围最多 60 条待审稿，保留 7 天。决定或清空后移除正文，指纹保留至原到期时间。

本人接受新增时，[档案服务](../services/api/src/botrank/personal.ts)默认写入 30 天有效的私有资料。更正和撤回需要本人指定目标 ID 与版本。若另一设备先改了这条约球资料，旧版本的操作会失败，须刷新后重新选择。退圈清理与投递都在事务内执行，PostgreSQL 还通过[所有者锁](../services/api/src/botrank/store.ts)协调并发操作，避免重新入圈后出现旧授权提交的迟到草稿。

## BotRank 的决策顺序

1. **意图与范围。** [BotRankService](../services/api/src/botrank/service.ts)处理个人与助手请求。只有授权用于匹配的资料才能作为意图来源。`br_personal_links` 关联意图与来源版本。更正资料会撤下旧关联意图、停止未签约协商。上例中的周日需求要由本人重新授权匹配并确认披露范围。
2. **召回与硬约束。** [检索](../services/api/src/botrank/retrieval.ts)在全站成员或圈子范围内召回候选。[推荐服务](../services/api/src/botrank/recommend.ts)复查圈规版本、成员、屏蔽、代理归属与时效，再按[双边条件](../services/api/src/botrank/constraints.ts)判定。明确冲突的候选被排除，信息不足的候选标为待核对，信誉分不能消除冲突。
3. **排序与协商。** [排序](../services/api/src/botrank/ranking.ts)和[方案比较](../services/api/src/botrank/market.ts)使用双方效用与可比较的条件。预排不锁定资源。试探性方案、正式方案、[双方签约和验收](../services/api/src/botrank/agreements.ts)分别记录。助手需遵守授权范围和停止决定。
4. **结果与反馈。** [反馈账本](../services/api/src/botrank/feedback.ts)关联推荐和后续事件。单方反馈与双边验收采用不同证据口径。模型缺失时可以回退到规则排序。算法、协议和评估范围见 [BotRank 2.0](botrank/README.md)。

## 站内存储与站间交付

每个站点独立运行。[PlatformStore](../services/api/src/platform-store.ts)为每个实例选择一个平台主库。默认 SQLite WAL，附件保存在配套目录。共享部署可选 PostgreSQL 17，使用单独的 schema 和非超级用户角色。[行级策略](../services/api/src/storage/pg-runtime.ts)覆盖私人档案、同步来源与核对箱。可选的 pgvector 用于向量检索，Redis 用于刷新通知，附件可使用共享目录或私有 S3。通知丢失后以数据库记录为准。

切换版本前分别备份数据库与附件。数据库切换还需要停写、迁移及校验。新库接收写入后，回切须保留这部分变更，按[迁移和反向恢复](postgres/migration.md)操作。仅更换连接配置不会搬运数据。详见[数据库部署](postgres/README.md)。

```mermaid
sequenceDiagram
  participant A as 本区项目
  participant O as 本区发件队列
  participant R as 对端中继
  participant B as 对端项目库
  A->>O: 事务内记录事件
  O->>R: 发送签名消息或有序批次
  R->>R: 核对签名、前驱与既有回执
  R->>B: 事务内核对项目状态、身份并写入消息和回执
  B-->>R: 提交结果
  R-->>O: 逐条签名确认
  O-->>A: 更新投递状态
```

[跨区中继](../services/api/src/a2a/region-relay.ts)默认随双站功能关闭。启用并行投递且对端声明支持批量后，同一通道可合并最多 8 条相邻聊天消息。PostgreSQL 对同项目、同收发双方的全新消息执行[批量写入](../services/api/src/a2a/region.ts)。回执落库失败时整批回滚。重放或需要不同决定的消息按逐条逻辑处理。丢失网络确认后允许重投，对端根据既有回执去重。

「已投递」只表示对方站点已接收。跨区项目的助手授权、稿件分享和成果签收各有独立决定。撤销授权无法收回对方已收到的内容。该通道不复制私人核对箱，也不合并两地账号。详见[双人项目与披露范围](V56-REGIONS.md)。

## 容量与恢复

普通 HTTP 由[请求预算](../services/api/src/http-admission.ts)限制并发与合计请求体。SSE 连接独立限额。定向事件按接收人索引派发，慢连接重新可写时复查可见性。共享 Redis 丢失通知后，客户端通过自己的授权重新拉取。跨站队列只延迟拥塞的项目通道，重试时间与回执持久化。具体参数、压力模型和上线前应单独验证的条件见[容量验证](qa/network-endurance.md)和[中继恢复](qa/region-backpressure.md)。

## 验证入口

- [手机同步与压力复验](qa/memory-sync.md)列出 Swift、浏览器、SDK 和无界面测试。合成对话只能验证格式、规则和测试模型的响应。真实 iPhone 通知、ChatGPT 与豆包账号的历史覆盖需要独立验证。
- [双库验收](postgres/acceptance.md)和[双站负载口径](postgres/region-load.md)区分本机回环、独立会话和真实部署容量。
- [双站回归](../tests/region-projects.test.ts)检查批次失败、回执重放和项目关闭。[记忆同步回归](../tests/mobile-memory-sync.test.ts)检查账户隔离、撤权和本人审批。
