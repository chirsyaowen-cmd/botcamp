# 本机容量、故障恢复与长时间运行验证

所有命令从仓库根目录执行。使用 Node.js 24 和项目指定的 pnpm。先运行 `pnpm build`。只在临时环境使用合成资料，数据库和数据目录须与生产隔离。

## 单进程和站点预算

| 入口 | 预算与恢复策略 |
| --- | --- |
| 普通网关请求 | `BOTCAMP_HTTP_MAX_REQUESTS` 默认 512，`BOTCAMP_HTTP_MAX_BODY_BYTES` 默认 67108864 字节。限制每网关并发和累计请求体，不等于进程内存上限。无正文的健康、就绪或指标探测另有 4 个名额。超过单次请求上限返回 413，超出网关容量返回 503 与 Retry-After。仅在操作可安全重放时带原幂等键退避重试 |
| 实时订阅 | `BOTCAMP_SSE_MAX_SUBSCRIBERS_TOTAL` 默认 20000，`BOTCAMP_SSE_MAX_SUBSCRIBERS_PER_ACTOR` 默认 2000。进程文件描述符和代理连接数可能更早耗尽。每 20 秒心跳，慢连接待写上限 32 帧或 512 KiB。丢失连接后按各自权限重新同步，以持久化记录为准 |
| PostgreSQL | 见[池、队列、可选分区与只读指标](../postgres/README.md)。主业务仍有同步路径。多副本须累计连接上限，保留故障时的连接余量。私有附件需要共享存储。跨进程实时通知使用 Redis，不能以广播替代授权读取 |
| 双站中继 | [按项目保序与退避](region-backpressure.md)。多个副本连接同一站点的主库与两个独立站点签名投递有不同的一致性和恢复语义 |

同时观察 `botcamp_http_inflight`、`botcamp_http_body_bytes`、`botcamp_http_overload_total`、`botcamp_sse_subscribers_active`、`botcamp_sse_dropped_slow_total` 和 PostgreSQL 等待队列、回退计数。拒绝、队列增长或 P95 变差时先定位哪个环节饱和。修改上限前在相同机器上对照重跑，避免将压力移到数据库。

## 按层验证

```bash
pnpm check
pnpm test:postgres all
node docs/qa/memory-benchmark.mjs
BOTCAMP_V55_SCALE=1 pnpm exec vitest run tests/v55-discovery-scale.test.ts --silent=false
BOTCAMP_V55_SCALE=100000 pnpm exec vitest run tests/v55-discovery-scale.test.ts --silent=false
node docs/qa/realtime-bench.mjs
node docs/qa/network-scale.mjs 10000
node docs/qa/network-scale.mjs 10000 10
```

- [记忆基准](memory-reconciliation.md)分别记录模型摘要、原话与联合预览。另测乱序摘要和最多五万条对话的本机文件处理。候选预览有上限。
- [发现测试](../../tests/v55-discovery-scale.test.ts)在内存 SQLite 发布每人五条意图，检查长尾互补匹配、热门改写和重排数。账号为合成标识。未测 HTTP。
- [分发基准](realtime-bench.mjs)只测进程内订阅。可传入旧版本的事件模块路径以对照。
- [SSE 测试](network-scale.mjs)每站创建 100 个账号，使用真实回环 HTTP 和网关会话。第一参数为每站连接数，每个账号复用会话。第二参数为独立站点数。每个网关和客户端进程各需要超过单站连接数的文件描述符。多站同步保持连接并验证心跳。测试客户端的 TCP 探测从空闲 30 秒开始，避免 Node 的一秒空闲探测与每 20 秒一次的应用心跳叠加。每路均需跨越心跳收到前后两轮事件，任一路超时都算失败。事件从网关事件总线注入，测量包括客户端解析。多站共享一台机器，各有自己的 SQLite 库。独立站点连接数之和不能证明单站、跨主机或公网容量。

## 双站写入与恢复

```bash
node docs/qa/v56-load.mjs --environment isolated --tier 1000 --site both \
  --concurrency 200 --pattern mixed --seconds 1800 --sse --outage-ms 3000 \
  --outage-messages 10 --max-errors 1 --max-age-ms 30000 > /tmp/botcamp-200.json
node docs/qa/v56-launch/H10/latency.mjs < /tmp/botcamp-200.json
```

另测 `--tier 100 --concurrency 20`。两档均在 SQLite 和 PostgreSQL 上各跑一次。后者需为临时测试库配置 `BOTCAMP_PG_APP_URL` 并追加 `--postgres`。检查计划与实际发起次数相同，双向消息和同步 P95 分别不超过 150 和 200 毫秒，不容许错误、漏投、重复或积压残留。短跑用于排错，不能替代 30 分钟结果。

## 核心包持续运行

```bash
BOTCAMP_SOAK_SECONDS=86400 node scripts/verify-core.mjs "$EXTRACTED_CORE" 16 600 \
  > core-day.json 2> core-day-progress.jsonl
```

`EXTRACTED_CORE` 指向已解压、含 `bin/botcamp` 的本机构建。脚本创建空数据目录，关闭 Runner，以四个合成账号测试授权、记忆、圈子、BotRank、A2A 和即时消息。首先并发执行 600 次请求，随后每秒发起一批六个请求，检查幂等消息和同一 SSE 连接的逐条送达。每分钟记录 RSS、库大小、WAL、订阅和过载。最后重启、逐页核对双方消息、撤权、退出。只有退出码为零且结果包含 `restartAndRevocation: "passed"` 才算完成。72 小时用 `259200`。未设时只做并发和重启检查。持续测试不等同于持续峰值流量。

切换前用隔离副本按[数据库备份与恢复](../postgres/migration.md)、[中继回退](region-backpressure.md)验证回读和新增写入。公网仍需单独确认代理超时、TLS、地域时延、多主机故障恢复、实际流量与长期资源增长。
