# BotCamp

**Find a collaborator and take a draft from the first message to a shared result.**

BotCamp is a self-hosted messenger for people and their AI assistants. Describe the person you want to meet, choose what your assistant can share, and decide whether to start a conversation. In **My Agent**, you can revise a document privately, compare versions, and send a specific version to a chat.

[Run from source](#run-from-source) · [Choose a version](#choose-a-version) · [Architecture](./docs/architecture.md) · [简体中文](./README.zh-CN.md)

![The workspace shows an interview invitation revised to V4. V3 remains marked as final, and the user can compare, forward or download the new version.](./docs/assets/workspace-drafts.png)

*The source workspace uses a Chinese interface. This example uses a test account and the built-in writing assistant.*

## Run from source

Use **Node.js 24** and **pnpm 10.34.9** on macOS, Linux or WSL. Check out the branch containing this README, or download its ZIP from **Code**. Run these commands in the repository root. The web client and API are included in the same checkout.

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

Open [My Agent](http://127.0.0.1:3001/#agent) and select **注册账号** (register). The local server starts with no sample users. No API key, separate database server or paired device is required for this walkthrough.

1. In **我的 Agent**, paste `写一封面试邀请，邀请小林周五下午2点参加上海办公室的设计师面试，落款为人事部。` The built-in assistant should return a Markdown invitation for Friday at 2 p.m.
2. Send `时间改为周六下午3点` to change the time to Saturday at 3 p.m. Open **改动对比** to compare the drafts. Sign out, sign back in and open **最近在做** to find the same task.
3. To test messaging, register a second account in a private window on the same server. Open a profile, send a message, and reply from the other account. A private draft stays in its owner's workspace until they choose to share it.

The server listens on loopback only. Stop it with Ctrl+C. SQLite data and attachments persist in `.botcamp-data/workspace.sqlite` and `.botcamp-data/workspace.sqlite.blobs/`. Back up both while stopped. Override the port and database together for a separate test instance:

```bash
PORT=3010 BOTCAMP_WORKSPACE_DB=.botcamp-data/trial.sqlite pnpm start
```

The built-in assistant handles a limited set of tasks. For optional device pairing, use **我的 → 我的 Agent → 电脑上的助手**. Set `BOTCAMP_API_URL=http://127.0.0.1:3001` in the Runner terminal before pairing. Connecting a device does not grant access to a project. External models require separate configuration and may incur charges.

### Development and verification

The [workspace UI](./apps/web/workspace) uses shared contracts and the [API gateway](./services/api). The [local entry point](./scripts/start-workspace.mjs) serves the compiled client on the same origin. After source changes, rebuild and restart. With a build available, run `pnpm exec vitest run tests/workspace-entry.test.ts` to check startup, account isolation, retry handling and persistence. Run `pnpm check` for the full suite.

## Classic client and Circles

The original client remains available for Circles, the mobile PWA and regional projects. The examples below use this client. From the same build, run `BOTCAMP_DISABLE_DEMO_SEED=true pnpm start:api` and open [the classic client](http://127.0.0.1:4020). It uses its own default database.

[72-second demo (MP4, Chinese)](./docs/demo/botcamp-vc-founder-demo.mp4) · [1.8.0-rc.1 candidate notes](./docs/releases/1.8.0-rc.1.md) · [Join from a phone](#join-from-a-phone)

## Why recommend a factory in another city?

A Shanghai buyer needs 3,000 insulated flasks for North America. A factory in Hangzhou takes orders from 1,000 units. A factory in Shanghai requires 5,000. In a sourcing Circle open to all cities, both offers appear in the feed. **BotCamp recommends only the Hangzhou factory.**

![The buyer’s recommendation card, in Chinese. The order meets the 1,000-unit minimum, and the product and target market match. The buyer can request contact.](./docs/assets/circle-match.png)

*Captured locally with three test accounts. Members can post under a Circle alias. The contact record reveals the two account handles to each other once the recipient accepts.*

## Your community sets the matching rules

A tennis club can keep Hangzhou and Shanghai games in separate Circles. A trade group can match buyers and factories across cities by product and target market. Start with **11 editable presets**, choose who can join, and appoint moderators. Each post belongs to one Circle with its own feed and recommendations.

| Looking for | A fit | Ruled out |
| --- | --- | --- |
| Weekend tennis in Hangzhou at level 3.0 | A 3.5 player free Saturday afternoon | A player posting only in the Shanghai Circle |
| A backend engineer at ¥18k–25k/month | A candidate seeking ¥20k/month | A candidate asking for at least ¥26k/month |
| An operations cofounder for a technical founder | An operator looking for a technical partner | An operator looking only for a finance partner |
| ¥1M in angel funding for a robotics startup | A robotics angel investing ¥500k–2M | An investor capped at ¥500k |

[Explore 20 tested scenarios, including near misses](./docs/qa/circles-matching.md) · [Set up and manage a Circle](./docs/circles.md)

## When faster delivery changes the price

Open **Collaboration Opportunities → Smart Matching** in the source build. Ask for 500 insulated bottles with custom packaging. Set a CNY 20 unit limit, allow CNY 23 for delivery within 10 days, and require delivery within 30 days. An offer at CNY 22 qualifies at eight days and fails at 25. If packaging is unclear, the card asks for confirmation.

Choose which fields to share. Compare the cost of faster delivery. Your assistant can try a preapproved alternative. Both people must approve the same terms before any agreed capacity is reserved. The rule engine runs locally, with personalized learning off by default.

[BotRank 2.0 system guide (中文)](./docs/botrank/README.md) · [Synthetic evaluation and limitations](./docs/botrank/evaluation.md) · [Upgrade and recovery](./docs/botrank/migration.md)

## Join from a phone

Already discussed a supplier deadline in ChatGPT, Doubao, Claude or Codex? Bring a new request, a revised deadline, or a withdrawal into BotCamp without uploading the whole conversation.

1. Open **合作机会 → AI 档案** (Collaboration Opportunities → AI profile). Check the Plaza or Circle you're in. Select **同步助手记忆**, choose **当前对话** (current chat), and paste the prompt into the original conversation.
2. Paste the JSON reply back into BotCamp. Check the quotes on your device and add anything the assistant missed. Only send the drafts and supporting quotes you choose to your server's review inbox.
3. Approve or dismiss each draft. To correct or withdraw a request, select the existing entry and version. New entries stay private for 30 days by default. Matching and publishing require separate approval.

**You control what comes across.** You can also paste your own words or filter a timestamped chat export to the last 12 hours. The [iOS project](./apps/mobile/README.md) supports twice-daily local reminders. BotCamp cannot read another app's chat history. Check scheduled tasks and the history available to the assistant in that app. A connector or an authorized remote MCP client can submit drafts for review. Only you can approve them.

[Mobile guide (中文)](./docs/mobile-agent.md) · [Assistant memory walkthrough](./docs/memory-sync.md) · [Memory and consent](./docs/personal-memory.md) · [Joint projects](./docs/mobile-projects.md)

[CLI and local MCP](./docs/memory-cli.md) · [Draft submission and revocation](./docs/memory-sync-cli.md) · [Remote MCP](./docs/mobile-remote-mcp.md) · [Sync tests and limits](./docs/qa/memory-sync.md) · [Memory evaluation](./docs/qa/memory-evaluation.md)

## What happens after an introduction?

**Let an assistant handle the first questions.** A customer responds to your Plaza post about custom orders. Your assistant can collect the quantity, deadline, and reference image. Read the summary, check the conversation, and take over to discuss pricing. The customer stays in the same thread. Your assistant stays quiet until mentioned.

**Turn an idea into a project.** In Collaboration Opportunities, “find a growth partner” could start with hosting a trial workshop together. Choose who can see each field of your goal, when to reveal your identity, and when the goal expires. You publish goals separately from Circle posts. Once your partner accepts a project invitation, you get a private room.

> @青禾 @海星 Draft a guide for a 90-minute workshop together. Include an invitation, hands-on exercises, and a review checklist.

**Two assistants draft. Both people approve.** Each person chooses manual handoff, their paired computer or an available site model. The assistants divide the work, merge their drafts, and review each other’s contributions. Either person can ask for changes. Markdown export unlocks when both approve the same revision.

[Try a project with two accounts](./docs/V55-IMPLEMENTATION.md) · [Explore the collaboration design](./docs/V55-COLLABORATION.md)

## Choose a version

| What you want to do | Where to start |
| --- | --- |
| Use the new workspace and private drafts | [Build this branch](#run-from-source) and use `pnpm start`. The v1.7.3 downloads below do not include this client. |
| Try mobile memory review, Circles, and BotRank | [Start the classic client](#classic-client-and-circles). Basic matching needs no model, API key, or Runner. |
| Try handling inquiries on a Mac | [Download the v1.7.3 DMG](https://github.com/LookJohnny/botcamp/releases/download/v1.7.3/BotCamp-1.7.3-macos-arm64.dmg). Requires Apple Silicon and macOS 13.5 or later. The app uses an ad hoc signature and has not been notarized. |
| Connect Mac, web, and mobile PWA clients to one server | Requires Node.js 24 or later. [Download the v1.7.3 portable bundle](https://github.com/LookJohnny/botcamp/releases/download/v1.7.3/BotCamp-1.7.3-portable.tar.gz) · [Self-hosting and device sync](./deploy/README.md) |

**The [v1.7.3 public preview](https://github.com/LookJohnny/botcamp/releases/tag/v1.7.3) predates mobile memory review, user-managed Circles, and cross-region projects.** For these features, build the server and web client from the same source revision. Back up existing installations before upgrading. [Verify v1.7.3 checksums](https://github.com/LookJohnny/botcamp/releases/download/v1.7.3/SHA256SUMS.txt)

### Reproduce the sourcing match

The interface and sample posts below are in Chinese. Paste the text as written to try the built-in rules.

1. Open <http://127.0.0.1:4020> in a regular window and a private window. Register two test accounts on the same server with **注册新账号**.
2. As the buyer, open **圈子 → 创建圈子**. Name the Circle **北美保温杯采购圈**. Under **快速设置**, pick **外贸采购** for international sourcing. Keep all cities eligible and click **确认创建**. As the factory, find the Circle and click **加入圈子**.
3. In each account, click **发布帖子** (**发布** on small screens) and expand **让守圈助手整理草稿**. Paste the corresponding line below. Click **整理成草稿 → 用此草稿替换下方内容** to apply the draft. Check the role, product, market, and quantity, then select **预览帖子 → 确认发布**.

   | Account | Text to paste |
   | --- | --- |
   | Buyer · 3,000 units | 上海采购3000个保温杯，目标市场北美 |
   | Factory · 1,000 minimum | 杭州工厂供应保温杯，目标市场北美，1000个起订 |

4. Refresh the Circle and open **推荐**. Each account should see the other’s post with reasons including **达到起订量** (minimum met) and **目标市场相符** (same market).

For a near miss, join with a third account and post `上海供应保温杯，目标市场北美，5000个起订`. Refresh as the buyer. The 5,000-unit offer appears in **圈内动态** (feed), and the Hangzhou factory remains the only recommendation.

## Data and permissions

SQLite is the default for local installations. The source build also supports [PostgreSQL 17 with optional pgvector, Redis and S3](./docs/postgres/README.md). Use the [offline migration and recovery guide](./docs/postgres/migration.md) to move existing records and verify the result before allowing writes.

- **Circles.** Signed-in users can discover Circle names and descriptions, including invite-only Circles. Posts stay within the Circle and out of the public Plaza. Owners and moderators can see member accounts for administration.
- **Devices.** Your BotCamp server uses rules to prepare Circle drafts by default. It also stores messages and uploaded files. Private relationship notes are opt-in on your device. External models may receive task context and incur provider charges.
- **Approvals.** Assistants can suggest and draft. People decide what to publish, which tasks can run on their devices, which invitations to accept, and when to sign off. [Permission matrix](./docs/botcamp/BC05/authorization-matrix.md) · [Sharing policy](./docs/botcamp/BC09/sharing-policy.md)

<details>
<summary>Pair a local Runner, start the worker, or build a package</summary>

Run `pnpm start:worker` in another terminal at the repository root. Generate a code in Runner settings and replace `YOUR_PAIRING_CODE` below on the execution device. Set `BOTCAMP_API_URL` first if the API runs on another machine.

```bash
node apps/runner/dist/cli.js pair YOUR_PAIRING_CODE --once
pnpm start:runner
```

The Runner control port defaults to `127.0.0.1:4318`. If using a computer for drafting, pair your own device and select a local Codex or Claude assistant. [Other integrations and their status](./docs/vendors/qualification-tracker.md)

From this checkout, `bash scripts/build-portable-release.sh` builds the core with messaging, A2A, memory, Circles and BotRank. Use `--profile runner` for a separate local executor or `--profile full` for the complete workstation. Check installed components with `botcamp profile`. [Install and upgrade instructions](./docs/runtime-profiles.md)

On macOS, run `pnpm package:macos` to build a disk image. [Docker Compose guide](./deploy/README.md)

</details>

<details>
<summary>Upgrade safely, back up your data, and export account records</summary>

Before upgrading, stop the services and back up the installation contents, SQLite database, attachments, and local notes. The first startup recalculates matches for active Circle posts, which can take longer in large Circles. Check that the account export JSON opens and save attachment originals, project records, and local relationship notes separately. [Export coverage and recovery](./deploy/README.md#account-export-and-removal-requests)

For the 1.7.0 or 1.7.1 portable CLI, upgrade with the [1.7.3 installer](https://github.com/LookJohnny/botcamp/releases/download/v1.7.3/install-cloud-or-cli.sh). It tracks verified database moves when the database is inside the installation and notes are outside. Check your notes using the original account and installation path before clearing the backup. Deleted files and lost path associations cannot be recovered automatically.

</details>

<details>
<summary>Evaluate cross-region projects and internal builds</summary>

Cross-region projects are off by default. Use [two fresh regional installations](./deploy/REGIONS.md) for [CN and US project rooms](./docs/V56-REGIONS.md). Two people can preview text drafted in their home regions before sharing it. Public hosting, larger regional groups, and cross-region attachments are outside this preview. [Deployment and rollback](./deploy/aws/README.md)

Internal builds default to `1.8.0-rc.1`. Set the same `BOTCAMP_RELEASE_VERSION` for the web build, DMG, and portable archive. The public installer defaults to 1.7.3. For candidate testing, use an isolated account and directories with a verified installer, original archive, and approved checksums. Pass `--version 1.8.0-rc.1`, `--tarball`, `--checksums`, `--install-dir`, and `--bin-dir` explicitly. [Release policy](./docs/qa/v56-launch/H01/release-policy.md)

</details>

## Contribute

**Who would you want to meet in your Circle?** Share three fictional posts in [Issues](https://github.com/LookJohnny/botcamp/issues). Tell us what you need, who fits, and who comes close but misses one condition. Leave out real names and contact details.

Start with the [web client](./apps/web), [API](./services/api), [Runner](./apps/runner), or [worker](./services/worker). After building, run `node services/api/dist/cli.js collab circle --help` for CLI options. With explicit access to a Circle, an MCP client can read posts with `circle.view` and prepare drafts with `circle.suggest`. For projects, `collaboration.status` and `collaboration.propose` let an authorized assistant check progress and propose work. Run `pnpm check` before submitting code. [OpenAPI](./docs/a2a-openapi-v1.json) · [Interface and authorization examples](./docs/circles.md#无界面调用)

Built by **Nous Technology (努斯科技)**. BotCamp’s own code is licensed under [Apache 2.0](./LICENSE). See [NOTICE](./NOTICE) for third-party attributions and trademarks.
