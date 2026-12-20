# 在命令行和 MCP 核对手机助手的记忆草稿

适用于 ChatGPT、豆包、Claude 和 Codex。先让助手在当前对话里整理，再核对原话，最后由本人决定是否存入私人档案。BotCamp 无法读取 iOS 上其他应用的历史。定时功能、可见的消息、时间戳和工具支持取决于具体客户端。看到一份有效的 JSON 也无法证明助手看到了全部上下文。

下列命令在构建后的仓库根目录运行。预览和原话对照不需要账号、网络或模型。预览结果仍可能含个人信息，避免写进公开日志或共享目录。

## 先在本机核对

```bash
node services/api/dist/cli.js collab personal sync providers
node services/api/dist/cli.js collab personal sync prompt chatgpt once
node services/api/dist/cli.js collab personal sync prompt doubao halfday
node services/api/dist/cli.js collab personal sync prompt chatgpt scheduled
```

Claude Code 和 Codex CLI 的聊天片段可用 `botcamp collab personal import Claude --recent < selected.jsonl` 或 `botcamp collab personal import Codex --recent < selected.jsonl` 在本机筛选。请先自行选择文件范围，命令不会遍历电脑上的会话目录。

从提示词命令返回的 `data.prompt` 复制提示词到你选中的对话。四个来源都可以生成以下三种提示词。

- `once` 是默认值，仅整理本次选中的对话。
- `halfday` 只整理最近 12 小时有依据的变化。
- `scheduled` 提示助手按本地时间每天 09:00 和 21:00 整理。命令只生成提示词。请在对应客户端核对任务是否真正建立。若不支持，可自行设提醒，再手动执行 `halfday`。提示词要求先输出草稿，不会自动外发或调用 MCP。

把助手回复保存为 UTF-8 的 `packet.json`。以下示例可离线试用。

```json
{
  "format": "botcamp.sync",
  "version": 1,
  "source": "chatgpt",
  "coverage": "partial",
  "items": [{
    "op": "add",
    "kind": "need",
    "text": "我想在杭州找个周末打网球的搭子。",
    "quote": "我想在杭州找个周末打网球的搭子。",
    "basis": "explicit"
  }]
}
```

```bash
node services/api/dist/cli.js collab personal sync parse < packet.json
node services/api/dist/cli.js collab personal sync review < comparison.json
node services/api/dist/cli.js collab personal sync supplement < change.json
```

1. `parse` 返回筛选后的 `data.packet` 和逐条的 `reviews`。每包最多 4,000 字符、8 条，每段最多 800 字符。各命令的单包输入限 16 KiB。遇到多余字段或敏感资料时，请先在本机缩减内容。
2. `review` 的输入是包含 `packet` 和 `originals` 的 JSON 对象。前者填入原始包，后者按筛选后条目顺序填入本人从对话里另行找到的原话数组，例如 `["我想在杭州找个周末打网球的搭子。"]`。每段最多 8,000 字符，总输入限 256 KiB。独立原话只在本地比对。包内选中的 `quote` 和 `previous` 则随草稿提交到本人选择的网关。
3. 对照结果为 `matched` 时，仍需本人检查语境和遗漏。`unverified` 表示缺少独立原话。`mismatch` 表示文字有差异或检查发现问题。三种结果均不会自动批准。
4. 助手漏掉一条时可用 `supplement`。例如将 `{"source":"doubao","op":"add","kind":"need","original":"我想在杭州找个周末打网球的搭子。"}` 保存为 `change.json`。更正用 `update`，撤回用 `retire`，两者都要另给旧原话 `previous`。补录仅生成覆盖范围为 `partial` 的待核对草稿。

如果已经有自己导出的聊天记录，可用 `node services/api/dist/cli.js collab personal import ChatGPT --recent < conversations.json`。它按本机当前时间只保留最近 12 小时内有明确日期的本人发言。省略 `--recent` 沿用[普通导入](memory-cli.md)。缺少时间不能据此证明没有发生变化。

### 带时间的半日草稿

v1 的可选时间字段仅用于复核。顶层 `now` 表示助手整理时间，每条变化的 `at` 表示原话时间，带 `previous` 的条目还必须有 `previousAt`。三者均采用带时区的 ISO 8601 字符串。没有可核对时间时，省略整组字段并声明 `partial`。不要编造时间。

`parse` 和 `review` 在有时间字段时额外返回 `clock`，包括 `from`、`through` 和 `excluded`。落在范围外的变化会被排除。先查看筛选结果，再按保留条目的顺序提供独立原话。输出的 `packet` 去除时间和被排除的原文。排除完全过期的消息后，如仍有当期条目，保留助手声明的覆盖级别。若新更正在窗口内但缺少窗口内的旧原话，则排除该变更并标为 `partial`。空列表不应带 `now`。所有原话均已过期时返回 `none`，不会据此撤回旧档案。时间不能替代授权、原话核对或版本选择。

## 本人管理待核对列表

本人在受信终端配置 `BOTCAMP_SESSION_TOKEN` 和网关地址 `BOTCAMP_URL`。勿把会话交给助手。使用 HTTPS，明文仅支持本机回环。也可以把 `--api-url "$BOTCAMP_URL"` 换成已有 SQLite 的 `--db-path FILE` 或已配置的 `--postgres`。三个入口均验证会话和成员范围。

```bash
node services/api/dist/cli.js collab personal sync --api-url "$BOTCAMP_URL"
node services/api/dist/cli.js collab personal sync --api-url "$BOTCAMP_URL" --json - < action.json
```

第一条列出 `data.pending` 和来源状态 `data.sources`。第二条接收一份本人核对的 [MemorySyncAction](../packages/contracts/src/memory-sync.ts)。HTTP 入口为 `POST /v1/platform/memory-sync`。各操作均可指定 `circleId`，只影响本人在该圈的独立范围。省略时使用全站私人范围。

| kind | 输入与作用 |
| --- | --- |
| `list` | 查看当前范围的草稿和来源状态 |
| `submit` | 提交筛选后的 `packet` 和 `confirmed: true`，只加入待核对列表。不要附加原始对话、独立原话、整份预览或比对结果 |
| `decide` | 提供草稿 `id`、`decision` 与 `confirmed: true`。可选 `dismiss` 忽略或 `accept` 采纳。新增和更正可提供核对后的 `text` |
| `clear` | 确认 `confirmed: true` 后清空当前范围的待核对列表。既有档案不受影响 |
| `issue` | 提供 `source`、1 到 30 天的整数 `days` 和 `confirmed: true`。签发仅写密钥。同一范围同一来源的新密钥替换旧密钥 |
| `revoke` | 提供 `source` 和 `confirmed: true`。撤回当前范围该来源的仅写密钥。另行撤回已授权的远程 MCP |

更正和撤回时在 `decide` 中另给 `target`，内容为本人从当前[档案列表](memory-cli.md)选中的 `id` 与 `version`。遇到 409 先重新核对版本，避免覆盖其他设备的修改。新增和更正默认存为私有，不自动用于匹配或发布。待核对草稿最长保留 7 天。相同变更跨入口重复投递时去重。

## 仅写转交

仅适用于你明确授权的受信连接器。向连接器提供所选包和仅写密钥，勿交付会话或原始对话。签发响应的 `data.writeKey` 仅出现一次。使用受保护的管道或凭据管理器把它单独保存为本人私有文件，在 Unix 上设置为 0600，禁止使用软链接。不要把密钥放到提示词、命令参数、URL 或日志。

```bash
node services/api/dist/cli.js collab personal sync send --api-url "$BOTCAMP_URL" --write-key-file "$KEY_FILE" < packet.json
```

此命令仅接受 `botcamp.sync` 数据包，忽略环境中的本人会话。发送前在本机校验并去掉时间与过期项。它以密钥作为 Bearer 凭据向 `POST /v1/memory-sync/inbox` 提交包对象，拒绝重定向。成功时仅返回 `pending_owner_review`。来源、账户和圈子由服务器检查，连接器不能指定账户、读取列表或决定采纳。收到 401 或 403 时请本人核对授权和来源。网络结果不明时先查看待核对列表，再决定是否重发。

## MCP 权限

- 本地桥由受信主机配置 `CollaborationMcpScope.personal`。仅打开 `drafts` 时，可使用 `personal.sync_prompt`、`personal.sync_preview`、`personal.sync_supplement` 生成模板和在本机核对。已有 `personal.import` 也支持 `recent: true`。网关仅校验授权，不接收预览文字。
- 本地 `personal.sync` 另需主机持有 `syncWriteKey`。主机在每次请求时校验会话，投递时只使用仅写密钥。工具参数仅包含 `packet`，值为选中的 JSON 字符串。禁止提供 `originals`、`circleId` 或 `confirmed`。
- [远程 MCP](mobile-remote-mcp.md) 必须注册并由本人单独勾选 `personal.sync`，采用同样的单字段输入。10 分钟 OAuth 授权仅限所选范围，不能用作长期定时任务凭据。远程工具收到的内容会传到所选站点，不能用来离线核对。
- 收到 `pending_owner_review` 后，助手应停止并请本人核对。所有 MCP 工具都不能代本人成为审批人。
