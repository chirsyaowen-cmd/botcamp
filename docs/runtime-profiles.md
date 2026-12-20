# 轻量核心和可选执行器

The default portable build contains the web application, API, worker, SQLite and PostgreSQL support. A separate Runner can pair with a site or attach to a matching core installation. `--profile full` keeps the combined workstation. The macOS desktop app continues to include its Runner. The commands below use local archives only.

| 使用场景 | 构建选项 | 实际入口 |
|---|---|---|
| 发消息、使用圈子、匹配、记忆、A2A、远程 MCP | 默认或 `--profile core` | `botcamp start`、`server`、`worker`、`collab` |
| 另一台电脑执行已授权的 Agent 任务或运行本地 MCP 桥 | `--profile runner` | 解压后用 `bin/botcamp runner --help`，按设备授权流程配对 |
| 本机同时运行核心和执行器 | `--profile full` 或在安装时加装匹配的 Runner | `botcamp start`、`botcamp runner` 和全部核心命令 |

只交换需求、使用手动交接或提交记忆草稿的用户可以使用核心包。依赖本地模型或个人电脑的自动任务仍需要可用的配对执行器和对应权限。选择助手来源不会启动第三方程序。安装目录中的 `SOURCE_COMMIT`、`RUNTIME_PROFILE` 与 `VERSION` 分别记录构建来源、主包类型和版本。用 `botcamp profile` 核对实际安装的组件。输出不表示已配对或获得授权。

## 在本地构建

使用干净源码、Node.js 24 和锁定的 pnpm。下列命令不会创建标签、上传文件或启动部署。只有需要执行器时才构建后两个包。默认核心的生产依赖从 API 和 Worker 的工作区依赖图解析，Web 使用 Vite 输出。单独的 Runner 拥有自己的依赖目录。

```bash
export npm_config_extend_node_path=false
pnpm install --frozen-lockfile
export BOTCAMP_RELEASE_VERSION="$(node scripts/release-policy.ts build-version)"
export BOTCAMP_PORTABLE_OUT_DIR="$PWD/out/local"
bash scripts/build-portable-release.sh
bash scripts/build-portable-release.sh --profile runner
bash scripts/build-portable-release.sh --profile full
```

## 安装与切换

从同一次受信构建取包和清单。切换前先停止本机写入并备份用户数据。以下示例将程序装进新的测试目录，复用相同路径可演练升级。不要让测试工作站与真实工作站共享数据目录。

```bash
dir="$BOTCAMP_PORTABLE_OUT_DIR"
pkg="BotCamp-$BOTCAMP_RELEASE_VERSION"
trial="$(mktemp -d)"
install_args=(--version "$BOTCAMP_RELEASE_VERSION" --checksums "$dir/SHA256SUMS.txt"
  --install-dir "$trial/runtime" --bin-dir "$trial/bin")
bash scripts/install-cloud-or-cli.sh "${install_args[@]}" --tarball "$dir/$pkg-portable.tar.gz"
"$trial/bin/botcamp" profile
"$trial/bin/botcamp" start --data-dir "$trial/data"
```

停止工作站后，可以用下列命令加装同版、同源码提交的 Runner。安装器先校验两个归档、核对组件与来源，再加载 Runner 帮助命令。全部通过才将程序目录切换到新版本。未发生切换时，原安装仍然可用。

```bash
bash scripts/install-cloud-or-cli.sh "${install_args[@]}" \
  --tarball "$dir/$pkg-portable.tar.gz" --runner-tarball "$dir/$pkg-runner.tar.gz"
"$trial/bin/botcamp" profile
```

直接安装完整工作站时，使用 `--tarball "$dir/$pkg-full.tar.gz"`，省略 `--runner-tarball`。从完整工作站或带扩展的版本切回核心时，使用核心包并显式加 `--core-only`。发现默认数据目录下的 Runner 配置或已安装的独立扩展时，安装器阻止意外移除。自定义数据目录可通过 `BOTCAMP_DATA_DIR` 指定。切回核心时保留原含执行器的程序目录，外部授权和任务状态仍须由本人管理。只想临时关停本机执行时，使用 `BOTCAMP_DISABLE_RUNNER=1 botcamp start`。

## 复验

```bash
bash docs/qa/runtime-profiles.sh "$dir"
node scripts/verify-core.mjs "$trial/runtime" 64 5000
```

第一条命令检查三种归档和安装切换。第二条使用临时 SQLite、本地 HTTP 和四个合成账号，检查消息、SSE、圈子、记忆、匹配、双方确认、重启和撤权。长期双站压力和 PostgreSQL 验收见[测试说明](./qa/memory-sync.md)。正式发布审批、签名和旧下载链路保持独立。
