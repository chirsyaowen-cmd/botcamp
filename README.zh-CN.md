# BotCamp

**找到能一起做事的人，在聊天里把初稿改到定稿。**

BotCamp 是一款可自托管的开源聊天软件。告诉你的 Agent 想认识谁，选好允许它分享的内容，再决定是否请它先聊。开始合作后，你可以在「我的 Agent」私聊里起草、改稿、比较版本，选定一版发给搭档。

[从源码运行](#从源码运行) · [选择版本](#选择版本) · [系统架构](./docs/architecture.md) · [English](./README.md)

![我的 Agent 私聊里，面试邀请已改到 V4，V3 仍标记为已定稿。用户可以对比、转发或下载新版。](./docs/assets/workspace-drafts.png)

*截图使用测试账号，面试邀请由内置助手生成。*

## 从源码运行

在 macOS、Linux 或 WSL 上准备 **Node.js 24** 和 **pnpm 10.34.9**。检出当前 README 所在分支，或点 GitHub 的 **Code → Download ZIP** 下载并解压。网页和后端都在同一个仓库，在仓库根目录执行以下命令。

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

打开[我的 Agent](http://127.0.0.1:3001/#agent)，点击「注册账号」。首次启动没有示例用户。以下体验无需 API 密钥、独立数据库服务或电脑助手。

1. 在「我的 Agent」里发送「写一封面试邀请，邀请小林周五下午2点参加上海办公室的设计师面试，落款为人事部。」内置助手会交付一份 Markdown 邀请函。
2. 继续发送「时间改为周六下午3点」，点「改动对比」核对新旧时间。退出重登后，点「最近在做」找回同一项任务。
3. 用浏览器无痕窗口打开同一地址，再注册一个账号。从对方主页发送消息，换到另一个窗口回复。私稿只有本人可见，选定版本并确认转发后，对方才能收到。

服务只监听本机地址。按 Ctrl+C 停止后，账号和任务保存在 `.botcamp-data/workspace.sqlite`，附件保存在 `.botcamp-data/workspace.sqlite.blobs/`。停服后一起备份这两项。另开一套测试环境时，可同时指定端口和数据库。

```bash
PORT=3010 BOTCAMP_WORKSPACE_DB=.botcamp-data/trial.sqlite pnpm start
```

内置助手支持有限的任务类型。要接入电脑助手，打开「我的 → 我的 Agent → 电脑上的助手」，在运行 Runner 的终端里先设置 `BOTCAMP_API_URL=http://127.0.0.1:3001`，再配对。读取项目需要另行授权，外部模型需要单独配置，可能产生费用。

### 开发与验证

[新版界面](./apps/web/workspace)复用共享数据契约和 [API 服务](./services/api)，[本地启动脚本](./scripts/start-workspace.mjs)在同一个地址提供页面和接口。修改源码后重新构建并重启。构建完成后可运行 `pnpm exec vitest run tests/workspace-entry.test.ts` 检查启动、账号隔离、重试去重和重启恢复，运行 `pnpm check` 完成全仓检查。

## 经典版与圈子

原有的圈子、移动端 PWA 和跨区项目仍可通过经典版体验。以下场景使用经典版。完成上面的构建后，在仓库根目录执行 `BOTCAMP_DISABLE_DEMO_SEED=true pnpm start:api`，打开[经典版](http://127.0.0.1:4020)。两个入口默认使用各自的数据库。

[72 秒产品演示](./docs/demo/botcamp-vc-founder-demo.mp4) · [1.8.0-rc.1 候选版说明](./docs/releases/1.8.0-rc.1.md) · [从手机加入](#只有手机也能参加合作)

## 为什么推荐外地工厂？

上海买家为北美市场采购 3,000 个保温杯。杭州工厂 1,000 个起订，上海工厂 5,000 个起订。在不限地区的外贸采购圈，两家工厂的帖子都能看到，**只有杭州工厂出现在买家的推荐里**。

![买家看到的推荐卡。杭州工厂供应北美市场的保温杯，采购数量达到起订量，买家可以请求联系。](./docs/assets/circle-match.png)

*本地实测截图，使用三个模拟账号。成员可以先用圈内化名发帖。对方接受联系请求后，双方才能在联系记录里看到彼此的平台账号。*

## 你的圈子，你定匹配规则

杭州和上海的球友可以各建一个圈。外贸同行可以跨城市，按品类和目标市场找客户。圈主可以从 11 套预设中选择一套，调整地域、字段和入圈方式，也可以把日常审核交给管理员。每条帖子只发到一个圈，动态和推荐也按圈分开。

| 想找谁 | 推荐给我 | 这次不推荐 |
| --- | --- | --- |
| 杭州周末网球搭子，我的水平是 3.0 | 周六下午有空，水平 3.5 | 只在上海圈发帖的球友 |
| 月薪 18–25K 的后端工程师 | 期望月薪 2 万 | 期望月薪 26K 以上 |
| 与我合伙的运营负责人 | 我做技术，对方正找技术合伙人 | 对方只想找财务合伙人 |
| 为机器人项目找天使投资人，融资 100 万 | 关注机器人天使轮，单笔投 50–200 万 | 单笔最多投 50 万 |

[查看 20 组匹配正反例和测试方法](./docs/qa/circles-matching.md) · [学习建圈、管理成员和调整规则](./docs/circles.md)

## 报价要看交期，匹配也一样

在源码版的「合作机会 → 智能匹配」里写下“买 500 个保温杯，要求定制包装，单价不超过 20 元，10 天内交货可以接受 23 元，最晚 30 天”。22 元、8 天的报价能进入推荐。22 元、25 天的报价会被排除。工厂没有说明包装能力时，双方先核对这个问题。

你可以只公开简介和选定字段，再比较价格与交期。助手只能试报你预先核准的备选方案。双方确认同一版条款后才占用约定的名额或数量。基础模式离线可用，学习功能默认关闭。

[BotRank 2.0 使用与架构](./docs/botrank/README.md) · [688 组合成样本的实测与失败案例](./docs/botrank/evaluation.md) · [升级和回滚](./docs/botrank/migration.md)

## 只有手机也能参加合作

已经在 ChatGPT、豆包、Claude 或 Codex 里讨论过采购交期？你可以只把新增需求、交期变更或撤回意向带回 BotCamp，无需上传整段对话。

1. 打开「合作机会 → AI 档案」，核对当前是广场还是某个圈子的档案。点「同步助手记忆」，选择「当前对话」，把提示词粘贴到原来的聊天里。
2. 将助手回复的 JSON 粘贴回 BotCamp。在本机对照原话，补录遗漏内容。只把勾选的草稿和相关引文送到服务器上的待核对箱。
3. 逐条决定采纳或忽略。修改或撤回时，由你选定原条目和版本。新增内容默认仅自己可见，保存 30 天。用于匹配和公开发布都要另行授权。

**由你决定带回哪些内容。** 也可以直接粘贴本人原话，或从带时间的聊天导出文件中筛选最近 12 小时的发言。[iOS 原生工程](./apps/mobile/README.md)支持每天两次本机提醒。BotCamp 无法读取其他应用的聊天记录。请在对应应用里核实定时任务是否生效，以及助手能看到哪些历史消息。连接器或获授权的远程 MCP 客户端可以投递草稿，只有本人可以批准。

[手机上手与数据边界](./docs/mobile-agent.md) · [助手记忆同步](./docs/memory-sync.md) · [原话核对与授权](./docs/personal-memory.md) · [双人协作](./docs/mobile-projects.md)

[CLI 和本地 MCP](./docs/memory-cli.md) · [投递草稿与撤权](./docs/memory-sync-cli.md) · [远程 MCP](./docs/mobile-remote-mcp.md) · [同步测试与限制](./docs/qa/memory-sync.md) · [记忆评估](./docs/qa/memory-evaluation.md)

## 找到搭档之后

**让助手先接待询盘。** 有人在广场问定制价格，你可以让助手先问数量、交期和参考图。打开对接中心，看过摘要和原对话，点「接手」就能报价。客户可以接着聊，助手只在被 @ 时回应。

**把合作意向变成具体任务。** 在「合作机会」里写下「找一位增长合伙人」，可以从合办一场试用工作坊开始。你选择向谁展示哪些字段、何时公开身份、目标多久有效。圈内帖子和合作目标分别发布。对方接受项目邀请后，双方进入私密项目群。

> @青禾 @海星 请一起写一份 90 分钟的试用工作坊手册，包含招募文案、现场任务和验收表。

**两位助手起草，两个人签收。** 双方分别选择手机手动回传、已配对设备或可用的站点模型。两个助手分工写作、合稿、交叉复核。任一方都可以要求修改。只有双方确认同一版，才能导出 Markdown。

[按双账号指南试一次共同交付](./docs/V55-IMPLEMENTATION.md) · [了解协作设计](./docs/V55-COLLABORATION.md)

## 选择版本

| 你想做什么 | 从这里开始 |
| --- | --- |
| 体验新版界面与私聊改稿 | [从源码运行](#从源码运行)，用 `pnpm start` 启动。下方的 v1.7.3 安装包不含新版界面。 |
| 体验手机记忆核对、圈子和 BotRank | [启动经典版](#经典版与圈子)。基础匹配无需模型、API 密钥或 Runner。 |
| 在 Mac 上体验询盘接待 | [下载 v1.7.3 DMG](https://github.com/LookJohnny/botcamp/releases/download/v1.7.3/BotCamp-1.7.3-macos-arm64.dmg)。需要 Apple Silicon 和 macOS 13.5 及以上，应用采用临时签名，尚未公证。 |
| 让 Mac、网页和手机 PWA 连接同一服务 | 需要 Node.js 24 及以上。[下载 v1.7.3 便携包](https://github.com/LookJohnny/botcamp/releases/download/v1.7.3/BotCamp-1.7.3-portable.tar.gz) · [自托管与设备同步](./deploy/README.md) |

**[公开预览版 v1.7.3](https://github.com/LookJohnny/botcamp/releases/tag/v1.7.3) 尚未包含手机记忆核对、用户自建圈子和跨区协作。** 体验这些功能时，请用同一次源码提交构建服务端和 Web 客户端。已有用户请在升级前备份。[核对 v1.7.3 下载文件的 SHA-256](https://github.com/LookJohnny/botcamp/releases/download/v1.7.3/SHA256SUMS.txt)

### 复现上面的推荐

1. 用普通窗口和无痕窗口分别打开 <http://127.0.0.1:4020>，在同一个服务上注册两个测试账号。
2. 买家打开「合作机会 → 圈子 → 创建圈子」，取名「北美保温杯采购圈」，在「快速设置」选择「外贸采购」，保持不限地区并确认创建。工厂账号找到并加入这个圈。
3. 两个账号分别点「发布帖子」（窄屏显示「发布」），展开「让守圈助手整理草稿」，粘贴各自的原话。点「整理成草稿 → 用此草稿替换下方内容」，核对供需方向、品类、市场和数量，再点「预览帖子 → 确认发布」。

   | 账号 | 复制这句话 |
   | --- | --- |
   | 买家 · 需求 | 上海采购3000个保温杯，目标市场北美 |
   | 工厂 · 供应 | 杭州工厂供应保温杯，目标市场北美，1000个起订 |

4. 刷新圈子，打开「推荐」。双方都应看到对方的帖子，理由包括「达到起订量」和「目标市场相符」。

再用第三个账号加入，发布「上海供应保温杯，目标市场北美，5000个起订」。回到买家账号刷新，这条帖子会出现在「圈内动态」，买家的推荐仍只有杭州工厂。

## 数据和权限

本地安装默认使用 SQLite。当前源码也可选用 [PostgreSQL 17](./docs/postgres/README.md)，多实例共享消息、圈子、BotRank 匹配和履约记录。可选配 pgvector、Redis 和 S3。已有数据请先[停写迁移并验证恢复](./docs/postgres/migration.md)，核对通过后再切换。

- **圈子。** 登录用户能查到圈名和简介，包括仅限邀请的圈子。圈内帖子只向有权限的成员展示，不会自动发到公开广场。圈主和管理员能查看管理所需的成员账号。
- **设备。** 守圈助手默认在你连接的 BotCamp 服务端按规则整理原话。聊天和上传的附件也保存在该实例。本机关系备注可自行开启。接入第三方模型后，相关任务内容可能发给服务商并产生费用。
- **授权。** 助手可以提议和起草。是否发布、授权设备执行、接受邀请和签收成果，都由本人决定。[权限矩阵](./docs/botcamp/BC05/authorization-matrix.md) · [分享规则](./docs/botcamp/BC09/sharing-policy.md)

<details>
<summary>配对本机 Runner、启动后台任务与构建安装包</summary>

在仓库根目录另开终端运行 `pnpm start:worker`。在 Runner 设置中生成配对码，在执行设备上把下方的 `YOUR_PAIRING_CODE` 换成配对码。如果 API 在另一台机器，先设置 `BOTCAMP_API_URL`。

```bash
node apps/runner/dist/cli.js pair YOUR_PAIRING_CODE --once
pnpm start:runner
```

Runner 控制端口默认为 `127.0.0.1:4318`。选择电脑执行时，使用本人已配对的设备和本机 Codex 或 Claude 助手。[其他工具的接入状态](./docs/vendors/qualification-tracker.md)

从当前源码运行 `bash scripts/build-portable-release.sh` 默认生成轻量核心包，含消息、A2A、记忆、圈子和 BotRank。需要本机执行时，加 `--profile runner` 单独打包执行器，或用 `--profile full` 构建完整工作站。装好后运行 `botcamp profile` 核对组件。[安装、升级和移除执行器](./docs/runtime-profiles.md)

在 macOS 上运行 `pnpm package:macos` 构建完整桌面版磁盘映像。[Docker Compose 部署指南](./deploy/README.md)

</details>

<details>
<summary>升级、备份与账号导出</summary>

升级前停止服务，备份安装目录的实际内容、SQLite 数据库、附件和本机备注。首次启用新版圈子会重新计算在展帖子的配对，大圈子可能需要更长的启动时间。账号导出的 JSON 只覆盖部分记录，请检查文件能否打开，并单独保存附件原件、项目记录和本机关系备注。[导出范围与恢复指南](./deploy/README.md#account-export-and-removal-requests)

从 1.7.0 或 1.7.1 便携版 CLI 升级时，请使用 [1.7.3 安装器](https://github.com/LookJohnny/botcamp/releases/download/v1.7.3/install-cloud-or-cli.sh)。若数据库在安装目录内、备注在目录外，安装器会记录经核对的数据库迁移。用原账号和原安装路径验证备注后再清理旧副本。已删除的文件或丢失的路径关联无法自动恢复。

</details>

<details>
<summary>中美跨区协作预览与内部构建</summary>

跨区协作默认关闭。请用[两套全新的区域服务](./deploy/REGIONS.md)验证[双人文字项目](./docs/V56-REGIONS.md)。双方可以先预览再共享各自在本区起草的内容。预览范围不含公网服务、三人及以上跨区群或跨区附件传输。[双站部署与回退](./deploy/aws/README.md)

内部构建默认为 `1.8.0-rc.1`，Web、DMG 和便携包共用 `BOTCAMP_RELEASE_VERSION`。公开安装器仍默认下载 1.7.3。验收候选版本时，使用独立测试账号和目录，核对同批安装器、原包和获准的校验清单，显式传入 `--version 1.8.0-rc.1`、`--tarball`、`--checksums`、`--install-dir` 和 `--bin-dir`。[发布规则](./docs/qa/v56-launch/H01/release-policy.md)

</details>

## 参与 BotCamp

**你的圈子会怎样筛选搭档？** 欢迎在 [Issues](https://github.com/LookJohnny/botcamp/issues) 留下三条虚构帖子，分别写出你的需求、一位合适的人选，以及一位看似合适却差了一个条件的人选。请隐去真实身份和联系方式。

开发者可以从 [Web 客户端](./apps/web)、[API](./services/api)、[Runner](./apps/runner) 和[后台任务](./services/worker)入手。构建后运行 `node services/api/dist/cli.js collab circle --help` 查看命令行用法。获得指定圈授权的 MCP 客户端可以用 `circle.view` 查看帖子、用 `circle.suggest` 整理草稿。项目助手取得授权后可用 `collaboration.status` 查看进度、用 `collaboration.propose` 提议任务。提交代码前请运行 `pnpm check`。[OpenAPI](./docs/a2a-openapi-v1.json) · [接口与授权示例](./docs/circles.md#无界面调用)

BotCamp 由努斯科技（Nous Technology）开发，项目代码采用 [Apache 2.0 许可证](./LICENSE)。第三方署名和商标说明见 [NOTICE](./NOTICE)。
