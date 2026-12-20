# PostgreSQL 17 与本地 SQLite

新安装默认使用 SQLite WAL。一个 API 实例只选择一个平台主库。切换环境变量不会搬运旧数据。已有账号和圈子需先执行[完整迁移、独立校验、反向恢复](migration.md)，按原站点分别操作。

| 使用场景 | 配置与入口 |
| --- | --- |
| 个人电脑、离线使用 | 保留 `BOTCAMP_PLATFORM_DB_PATH` 和对应的 `.blobs` 目录。无需数据库服务。Runner 设备账本继续留在本机 |
| 自托管共享站点 | [Compose 本地启动](../../deploy/postgres/README.md)，或为 API 指定 PostgreSQL 17 专用数据库身份和 schema |
| 推荐与检索 | [pgvector 与 HNSW](vector.md)可选。没有扩展时保留词项召回和便携向量打分。无需按候选调用模型 |
| 多个网关 | 各网关连接同一站点的同一 schema。按需配置[Redis 加密刷新通知](redis.md)，附件使用[共享存储或私有 S3](objects.md)。跨站使用原有签名中继 |
| 验收 | [两种数据库实测](acceptance.md) · [双站负载](region-load.md) · [结构与并发](schema.md) · [查询兼容边界](query.md) |

### 多网关下的本地助手

使用同一 PostgreSQL 主库和 schema 的网关可以分别接收 Runner 领取、状态查询、进度和回执请求。专属助手、定时简报和推荐对话的[私有任务](../../services/api/src/a2a/v55-execution.ts)由原网关持有授权回调、提示词和临时结果。接入网关先核对设备凭据、任务归属和租约，再将操作转交原网关。原网关重新检查授权并在同一事务中执行操作和写回响应。已完成的回执只能按原内容幂等确认。浏览器和 Runner 无需固定到同一进程，Redis 也无需参与。

[转交机制](../../services/api/src/storage/private-turn-relay.ts)使用仅后端可访问的 PostgreSQL 非日志表 `__bc_private_turn`。每个请求使用临时密钥加密，请求和响应的有效期共 1.5 秒，读取一次即删除，残留密文在启动或定期清理时移除。只有持有活跃私有任务的进程轮询该表。任务日志和心跳事件不包含这些提示词与模型回复。SQLite 的单进程路径直接调用本机授权，无需中转。

升级前先等在途私有任务结束，再统一更新同一站点的网关。旧版无法处理新中转请求。若授权进程退出，其他实例可以接收普通任务，也能继续处理其他存活进程的私有任务。失联期间，未被领取的任务留在原队列，进行中的操作会得到可重试的 HTTP 503。重启后的进程没有旧的授权回调，无法接管。任务过期后失效，心跳不能延长授权。若设备已开始执行，先核对执行和计费记录，避免重复发起。可运行 `pnpm test:postgres replicas` 验证跨进程领取、撤权、原进程中断和过期清理。

## 启动与切换

桌面应用和便携包都随附 PostgreSQL 与 Redis 客户端，默认 SQLite 运行无需启动这些服务。移动或复制时请保留整个应用目录和相对符号链接。便携包内的迁移脚本与运行指南支持离线使用，未随包提供的测试和源码链接指向构建时的完整提交。离线复验可在同一提交的源码目录运行下文命令。

在可信网络上使用 UTF-8 数据库、单独的非超级用户账号和该账号拥有的独立 schema。禁止应用角色使用 `BYPASSRLS`。应用在自己的 schema 内维护表、索引、函数和策略。管理员可以预建 schema 并授予 CONNECT、TEMPORARY、public USAGE，撤销 public 的公共 CREATE 权限。未预建时该角色还需要数据库 CREATE 权限。应用无需安装扩展的权限。生产连接使用已校验证书的 TLS。单独保护数据库凭据、附件、密钥和备份。

用服务管理器将 `BOTCAMP_POSTGRES_URL` 注入进程环境，不写进命令行、日志或仓库。以下例子假设 schema 已按要求初始化，站点配置由操作者提供。

```bash
export BOTCAMP_STORAGE_DRIVER=postgres
export BOTCAMP_POSTGRES_SCHEMA=botcamp
export BOTCAMP_PG_BLOB_DIR=/srv/botcamp/pg-blobs
export BOTCAMP_DISABLE_DEMO_SEED=true
export BOTCAMP_CLEAN_WORKSPACE=true
node services/api/dist/cli.js
```

`BOTCAMP_POSTGRES_SCHEMA` 缺省为 `botcamp`。名称限定小写字母开头，最多 48 位，只含小写字母、数字、下划线。公共和系统 schema 保留。禁止用一个站点的 schema 托管另一个站点。仅设置 `DATABASE_URL` 或 `BOTCAMP_POSTGRES_URL` 不会触发迁移。显式选择 PostgreSQL 后连接失败会报错，禁止悄悄回落为 SQLite。通过 `GET /healthz` 核对 driver 与 RLS，通过 `GET /readyz` 检查平台连接、写权限及异步池临时表写入。指标 `botcamp_postgres_schema_bytes` 包含本 schema 表、索引和序列，不含 WAL、附件和其他站点。

GUI、CLI 和 MCP 经同一授权服务。普通用户的 CLI 使用 `--api-url`。只有受信主机操作者可在已配置数据库的环境中使用 `collab botrank --postgres` 等命令，仍需有效的个人会话。数据库连接串不得交给浏览器、用户、Runner 或第三方助手。

## 代码路径

```mermaid
flowchart TD
  user["Web · CLI · MCP"] --> api["网关身份校验与授权"]
  api --> services["圈子 · 消息 · 任务 · BotRank"]
  services --> store["PlatformStore"]
  store -->|本地模式| sqlite["SQLite WAL + 本地附件"]
  store -->|共享模式| pg["本区 PostgreSQL 17"]
  api --> pool["异步池 · 就绪检查 · 调度锁 · 清理"]
  pool --> pg
  pg --> search["GIN 检索 · 倒排索引 · 可选 HNSW"]
  services --> objects["授权附件 · 可选 S3"]
  api --> redis["可选 Redis 刷新通知"]
  pg --> relay["本区队列与签名中继"]
  relay --> peer["对端独立站点"]
```

1. [CLI](../../services/api/src/cli.ts) 显式选择存储并配置可选通知总线。[网关](../../services/api/src/index.ts) 将连接配置交给 [PlatformStore](../../services/api/src/platform-store.ts)。本机模式沿用原生 `node:sqlite`。PostgreSQL 模式由[专用连接](../../services/api/src/storage/postgres.ts)和[工作线程](../../services/api/src/storage/pg-worker.ts)执行真实 SQL。既有事务回调保持同步契约。所有持久化业务读写在 PostgreSQL 完成，不在本机另建 SQLite 副本。
2. [结构适配](../../services/api/src/storage/pg-schema.ts)按源码定义维护业务表、约束、触发器、位置序号和逆向恢复所需的目录。[查询适配](../../services/api/src/storage/pg-query.ts)处理现有应用使用的 SQL 子集。新查询需有两个后端的测试。兼容 API 只供仓库代码使用，不接受任意用户 SQL。
3. [异步事务池](../../services/api/src/storage/pg-async.ts)在每个网关默认至多借用四条额外连接。每次事务单独设置路径和上下文，失败时回滚，坏连接丢弃。任务调度通过事务级互斥锁协调。过期票据、分页快照、发帖配额和私有草稿通过有界批次和 `SKIP LOCKED` 清理。旧事务使用固定连接与对应 schema 的写锁。外层隐式保存点将开启事务、获取写锁和创建保存点合并发送，释放与提交也合并发送。嵌套回滚和最终提交仍由数据库执行。兼容层仍会阻塞当前 Node 线程，不能据此推算线性扩容。为每个副本预算一条固定连接，另加异步池、独立任务和运维连接。固定连接模式不适配事务级连接代理。
4. [权限与共享状态](../../services/api/src/storage/pg-runtime.ts)在完整初始化后对 34 张表启用并强制行级策略（含 [AI 档案与来源关联](../mobile-agent.md)、同步来源与待核对草稿），涉及会话、消息、附件、任务、授权、票据、分页和 BotRank。每次匹配与推荐流事务绑定已鉴权的用户和范围，退出或回滚时还原。旧业务、迁移、跨方结算仍在可信后端上下文内执行原有成员、封禁、授权、版本与披露检查。RLS 是额外约束，连接上的上下文变量不可作为独立身份凭证。数据库所有者有能力改策略，不能让不可信方取得应用角色。一次性票据仅存摘要，原子消费后重新查验会话。快照按账号及筛选条件绑定，后续页面重新检查可见性。
5. [BotRankService](../../services/api/src/botrank/service.ts)复用原有意图、硬约束、双边效用、匹配、协商、履约和反馈逻辑。索引更新在同一事务发布。候选回查、反馈写入、图和信誉信号按批处理。报价、私有策略、容量和确认记录位于同一主库。模型按摘要核对，模型缺失或不匹配时回退规则基线。
6. [区域投递](../../services/api/src/a2a/region-relay.ts)在数据库事务内连续分配队列号，以通道锁约束并发投递，收件侧按标识去重。[增量同步](../../services/api/src/a2a/region-sync.ts)协调回执顺序。中继仍可能重传，外部系统消费副作用时必须遵守幂等协议。

## 共享站点容量与回退

默认无需调整。按各网关副本数累计连接预算，另为迁移、备份和故障切换预留空间。

| 可选环境变量 | 每个网关的行为 |
| --- | --- |
| `BOTCAMP_PG_TASK_POOL` | 1–64，默认 4。限制异步任务连接，另有一条固定业务连接 |
| `BOTCAMP_PG_TASK_QUEUE` | 0–1024，默认与池上限相同。在途和排队任务合计达到两项之和后拒绝新任务，错误码 `PG_TASK_BUSY`。就绪检查失败会返回 503。定时清理在下轮再试 |
| `BOTCAMP_PG_METRICS_URL` | 同一站点只读副本，另用至多一条连接，仅查询 `/metrics` 的 schema 占用，数据可能滞后。连接超时 1.2 秒，语句超时 2 秒。出错回到主库。请通过机密配置注入可信连接串。授权、写入和就绪检查始终访问主库 |
| `BOTCAMP_PG_QUOTA_PARTITIONS` | 1–32，默认 1。仅首次建发帖限流表时按账号哈希分区。已有表与有效配额不会重建或迁移，修改此值无法重新分区 |

重叠的异步就绪探测和容量采样各共享一次进行中的查询，完成后即失效。查看 `botcamp_postgres_task_connections`、`botcamp_postgres_task_queue`、`botcamp_postgres_task_rejected_total` 和 `botcamp_postgres_metrics_fallback_total` 判断池压力和只读副本回退。会话过期、历史会话及撤销清理索引在启动时自动补建。大表应先在维护窗口验证建索引的写锁耗时。回切旧版可保留这些索引。

普通站点回退时移除上述配置。采用配额分区的站点禁止混用旧网关，旧清理逻辑可能误删其他分区同一物理行号的有效记录。回退前先停所有写入和清理，备份并核对目标 schema。移除分区配置，在应用角色的数据库连接上将 `search_path` 仅设为该站点 schema，执行以下原子转换。核对新旧表行数及配额窗口一致再启用旧网关。原分区表留作核验，按站点保留策略在限流窗口结束后处置。

```sql
DO $quota_rollback$
BEGIN
  LOCK TABLE __bc_post_quota IN ACCESS EXCLUSIVE MODE;
  IF NOT EXISTS (SELECT FROM pg_partitioned_table WHERE partrelid='__bc_post_quota'::regclass) THEN
    RAISE EXCEPTION 'Expected partitioned quota table';
  END IF;
  ALTER TABLE __bc_post_quota RENAME TO __bc_quota_preserved;
  ALTER INDEX __bc_quota_actor RENAME TO __bc_quota_preserved_actor;
  ALTER INDEX __bc_quota_expiry RENAME TO __bc_quota_preserved_expiry;
  CREATE TABLE __bc_post_quota(
    owner text NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
    expires bigint NOT NULL
  );
  INSERT INTO __bc_post_quota SELECT owner,expires FROM __bc_quota_preserved;
  CREATE INDEX __bc_quota_actor ON __bc_post_quota(owner,expires);
  CREATE INDEX __bc_quota_expiry ON __bc_post_quota(expires);
END;
$quota_rollback$;
```

## 本机复验

使用 Node 24、仓库指定的 pnpm、可在 PATH 调用的 PostgreSQL 17 工具和非 root 系统用户。安装 pgvector 0.8、redis-server 和本地 S3rver 后可执行所有相关专项。设置 `BOTCAMP_TEST_S3RVER` 为 S3rver 模块绝对路径。缺少可选组件时检查测试输出中的跳过项。浏览器回归另需 Python Playwright 和 Chromium。使用无外部模型、无生产凭据的临时工作目录。

```bash
pnpm check
pnpm test:postgres
pnpm test:postgres browser
pnpm test:postgres bench
```

[脚本](../../scripts/test-postgres-local.sh)只启动全新的本地 Unix socket 数据库，随机私有目录，禁用 TCP。测试使用普通应用角色。脚本结束后关闭并清理该临时集群。单项可用 `storage`、`replicas`、`migration`、`replay`，不传参数依次运行四组。回放测试中有少数预先写入旧 SQLite 文件的升级夹具，保留其原始路径和断言。测试逐文件报告 PostgreSQL 连接数和此类例外。

## 运维边界

- 一次切换只允许一个写入源。旧 SQLite 快照在新库接收写入后失效。回切前先停写，导出当前数据库并核验附件和业务记录。内置 SQLite 管理备份接口在 PG 模式会拒绝请求。还要定期演练数据库原生备份、WAL 恢复和对象版本恢复。
- 多副本应共享站点配置、区域签名、Redis 命名空间和对象存储。Redis 断开时依赖重新读取业务记录。不能把通知当作结算凭证。私人 CLI 记忆、设备账本、旧版临时工件与部分在线心跳仍有本机状态，应提供持久目录和合适的会话路由。
- 网关进程或数据库连接中断时，未提交事务由数据库回滚。连接中断后先核对已提交的业务标识，再由进程管理器替换不健康实例。不会自动重放提交结果未知的写入。真实跨区时延、主备切换、托管存储一致性、生产大库恢复窗口和业务成效尚需目标环境验证。
