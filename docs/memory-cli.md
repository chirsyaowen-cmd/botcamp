# 在命令行和本地 MCP 核对个人档案

整理 ChatGPT 或豆包最近的变化时，参阅[手机助手记忆草稿](memory-sync-cli.md)。`personal import` 可加 `--recent`，只预览最近 12 小时有明确时间的本人消息。

需要核对历史上下文时，优先选取你自己说过的话。BotCamp 只处理你提供的片段或导出文件。它无法读取其他手机应用的历史，也无法证明一份聊天导出完整、真实。只有助手摘要时，可以先列出待核实的问题。

## 离线预览

在已构建的仓库根目录运行。以下命令从标准输入读取 UTF-8 内容，无需账号、模型或网络，也不会更改档案。参数中的来源标签可省略，最多 40 个字符，请勿填写文件路径或私人身份信息。

```bash
node services/api/dist/cli.js collab personal import 豆包 < selected.txt
node services/api/dist/cli.js collab personal import ChatGPT < conversations.json
node services/api/dist/cli.js collab personal parse 豆包 < summary.txt
node services/api/dist/cli.js collab personal review < comparison.json
node services/api/dist/cli.js collab personal reconcile < pair.json
```

- `import` 接受原话、标明角色的对话、支持的聊天 JSON，或从 BotCamp 选出的可迁移副本。压缩包请先在本机解压。每次最多 8 MiB，预览前 300 条。无角色标记的纯文本按本人提供的片段处理，混合对话请保留说话人标签。检查 `data.items`、`skipped`、`redactions`、`truncated` 和 `warnings`。自动遮盖有遗漏风险，请逐条确认。
- `parse` 沿用助手摘要入口，支持纯文本和包含 `items` 的摘要 JSON。不要将助手生成的内容冒充原话导入。
- `review` 每次比对一条内容。下例可存作 `comparison.json`。仅有摘要时省略 `original`。

```json
{
  "original": "杭州周六上午想找网球搭子，只打单打",
  "draft": "上海周六上午想找网球搭子，只打单打"
}
```

检查 `data.review.status`。本例地点发生变化，结果为 `blocked`，需纠正后再核对。缺少对照原文时，`check` 和 `no_source` 提醒本人确认。`ready` 仅表示本地规则未发现疑点。请一并查看 `issues[].question` 和 `evidence`，尤其留意否定、金额、条件依赖和任务归属。摘要和原话分别限 800 和 8,000 个 UTF-16 码元，输入 JSON 最多 64 KiB。置信度描述核对依据，无法作为事实证明或授权。

## 多段原话核对与增量预览

将本人选中的文本或对话 JSON 字符串放入 `text`，将助手摘要放入 `summary`。下例可以保存为 `pair.json`。后一个需求在摘要中缺失，系统将补入本机预览并等待本人选择。

```json
{
  "source": "豆包",
  "text": "杭州周六上午想找网球搭子，只打单打。\n\n我需要一位产品摄影师。",
  "summary": "杭州周六上午想找网球搭子，只打单打。"
}
```

`source`、`recent` 和 `known` 为可选字段。设 `recent` 为 true 只处理最近 12 小时有时间的对话。可用 `known` 传入最多 300 条同一范围内已核对的文字，先处理撤回与补充，再略过相同内容。CLI 不会主动读取档案。摘要可留空，最长 40,000 字符。原文限 8 MiB，整份 JSON 限 16 MiB。

结果的 `checks` 与本人原话候选 `items` 顺序一致。`exact` 表示文字一致，`changed` 表示内容不同，`missing` 表示未找到明确对应摘要。配对成功时 `summaryIndex` 从 0 开始。`unlinked` 为未配对的摘要数。`unchanged` 为按已知内容略过的条数。结果不会自动保存、撤回、更新或授权匹配。已入档的旧要求仍需本人单独撤回或替换。

## 本人确认并分范围保存

登录后由本人在受信环境配置 `BOTCAMP_SESSION_TOKEN`。禁止将会话交给助手。非本机地址使用 HTTPS。可将下列命令中的 `--api-url "$BOTCAMP_URL"` 替换为 `--db-path 文件路径` 或已配置的 `--postgres`。只指定一种存储入口。

```bash
node services/api/dist/cli.js collab personal --api-url "$BOTCAMP_URL"
node services/api/dist/cli.js collab personal --api-url "$BOTCAMP_URL" --json - < reviewed-action.json
```

第一条查看本人档案。第二条接收一份本人已核对的 [PersonalAction](../packages/contracts/src/personal-agent.ts)。请只填写选中的字段。下例展示一条确认后的私有摘录。来源位置使用 `import` 返回的定位符。不要附带原始文件、其他消息、审核报告或完整预览响应。

```json
{
  "kind": "save",
  "confirmed": true,
  "items": [{
    "kind": "need",
    "text": "杭州周六上午想找网球搭子，只打单打",
    "basis": "explicit",
    "source": "豆包",
    "scope": "private",
    "days": 30,
    "capture": {"origin": "chat", "locator": "c1:m1", "redactions": 0, "reviewed": true}
  }]
}
```

一次选 1 至 30 条，只保存本人核对过的最终文字。助手推断保留 `basis: "inferred"`。如需记录助手摘要来源，使用 `capture.origin: "summary"`。导入材料先保留私有，再由本人单独通过 `replace` 授权用于匹配。实际发布另需确认。

每次操作可在顶层加入 `circleId` 指定该圈内的本人档案。省略时使用独立的全站本人档案。圈内档案仍属私人资料，读取前服务会检查成员资格。

| 操作 | 本人提供的内容 |
| --- | --- |
| `list` | 查看当前范围的档案、证据和修订记录 |
| `suggestions` | 读取当前范围可采纳的合作经历和偏好建议 |
| `adopt` | 提供刚刚核对的 `suggestionId` 和 `confirmed: true`，保存为私有 |
| `replace` | 提供原 `id`、`version`、新 `item` 和 `confirmed: true`。修改正文时先存为私有 |
| `delete` | 提供 `id`、`version` 和 `confirmed: true` |
| `clear` | 提供当前范围刚核对的 `revision` 和 `confirmed: true` |

## 仅导出选中的条目

本人先执行 `list`，在 `selection.json` 中填写选中的编号和版本，例如 `{"refs":[{"id":"选中条目的编号","version":1}]}`。圈内导出需在顶层附上同一个 `circleId`。必须逐条选择，未选择、重复选择或版本失效均拒绝整次导出。

```bash
umask 077
node services/api/dist/cli.js collab personal export --api-url "$BOTCAMP_URL" --json - < selection.json > selected-memory.json
node services/api/dist/cli.js collab personal import < selected-memory.json
```

请使用新的私有文件名并检查命令退出状态。`export` 成功时直接输出 `botcamp.memory` 第 1 版 JSON，含导出时间和每条的类型、文本、期限、到期时间。文件是明文，远端模式会先将当前范围的档案读取到本人运行 CLI 的设备，再在本地选择。副本不包含会话、记录编号、证明或匹配授权。重新导入只产生私有候选，按剩余完整天数计算期限。用后妥善清理副本。

## 让助手在本机协助核对

可信宿主可在 [LocalReverseMcpBridge](../apps/runner/src/a2a-mcp-bridge.ts) 的 `collaboration.personal` 中授权 `drafts: true`。助手只能调用宿主明确开放的工具。桥接器每次向网关验证会话，导入和比对只处理本次调用提供的文本，不将原话发送到网关。会话失效或网关不可达时会拒绝调用。请注意所用助手自身的数据处理范围，完全离线使用上面的 CLI。

| 本地 MCP 工具 | 参数 |
| --- | --- |
| `personal.prompt` | 可选 `source`，取得摘要模板 |
| `personal.parse` | 助手摘要 `text` 及可选 `source` |
| `personal.import` | 本人提供的片段 `text` 及可选 `source`、`recent`、`summary`、`known`。摘要核对使用同一契约，文件请在 CLI 处理。桥接请求整体限 512 KiB |
| `personal.review` | `draft` 和可选 `original` |

助手应在 `result.structuredContent` 中读取候选或核对结果。遇到 `pending_owner_review` 必须停下并请本人核实。工具不能访问档案、导出、保存、采纳、授权或发布。待办数需另授 `pendingCount`。这些本机工具不扩大远程 MCP 的授权。

CLI 失败时返回非零退出状态与 `error.http_status`，MCP 工具错误查看 `error.data.http_status`。400 请检查输入，401 需有效会话，403 请停止并检查授权，409 需本人重新查看版本并选择。不要自动代替本人确认或覆盖新版本。

[无界面验收测试](../tests/mobile-memory-cli.test.ts) 可通过 `pnpm exec vitest run tests/mobile-memory-cli.test.ts` 执行。已配置隔离 PostgreSQL 测试库时加上 `-c vitest.postgres.config.ts` 可复验相同流程。
