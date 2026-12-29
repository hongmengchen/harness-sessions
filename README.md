<p align="center">
  <img src="assets/icon.svg" width="88" height="88" alt="Harness Sessions Logo">
</p>

<h1 align="center">Harness Sessions</h1>

<p align="center">浏览本机 Codex、Claude Code 与 Antigravity 会话，记录笔记、待办与关联会话。</p>

<p align="center">
  <a href="https://github.com/hongmengchen/harness-sessions/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/hongmengchen/harness-sessions?color=08796f&amp;label=release"></a>
  <a href="https://github.com/hongmengchen/harness-sessions/actions/workflows/ci.yml"><img alt="Windows CI" src="https://github.com/hongmengchen/harness-sessions/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-08796f"></a>
</p>

<p align="center">
  <a href="https://github.com/hongmengchen/harness-sessions/releases/latest"><strong>下载 Windows x64 安装包</strong></a> · <a href="https://github.com/hongmengchen/harness-desk">在 Harness Desk 中使用</a> · <a href="https://github.com/hongmengchen/harness-sessions/issues/new/choose">反馈问题</a> · <a href="CONTRIBUTING.md">参与贡献</a>
</p>

![Harness Sessions 会话与笔记](docs/screenshot.png)

*当前界面截图，展示隔离的示例数据。* · [品牌资产](docs/brand/README.md)

## 终端和脚本

下载 [Windows x64 通用包](https://github.com/hongmengchen/harness-sessions/releases/latest/download/harness-sessions-plugin.zip)，对照 SHA256SUMS.txt 校验后解压。独立终端需要 Node.js 24，可直接运行同名 .cmd。Desk 内的 TUI 也需要 PATH 中的 Node.js 24。安装桌面应用仍可使用原安装器。

```powershell
node cli.cjs --help
node cli.cjs list --project . --json
node cli.cjs tui
```

支持 list --agent codex --search TEXT --page 1 --limit 40、read --agent codex --id ID、inspect 和 resume。继续会话仅限交互终端且依赖对应官方客户端。

TUI 用方向键选择、Enter 查看、Esc 返回、q 退出。普通命令不提示输入，`--json` 只向 stdout 输出结果。错误写入 stderr，退出码 0 表示成功、1 表示执行失败、2 表示用法错误、130 表示取消。取消等待不会撤销已提交给共享后台的操作。

## 使用

切换 Agent 时清除上一个来源的搜索与项目范围。单个 Agent 只列出它自己的项目，包括索引里暂无记录的项目。相同路径可以在三个来源中有不同归属。项目视图使用本机可读取的原生顺序，缺失的排序信息按来源列表或最近更新补齐。客户端未公开的分组、云端数据和其他设备上的状态可能不同。

在左栏选择 **按项目** 或 **最近更新**。按项目时每组默认展示五条，可展开更多。最近更新把当前范围内已加载的各 Agent 会话按时间倒序显示，标题下方是所属项目。两种视图共用搜索、Agent 和项目筛选，右侧保留正在阅读的内容。右侧时间按分钟、小时或天显示，悬停查看具体日期。归档会话通过列表顶部的归档按钮单独查看。

左栏的 **统计** 查看全部项目各 Harness 的未归档会话、已识别的处理中与等待操作数量，并可打开对应会话。运行状态按会话而非子任务计数；Codex 和 Claude 依赖进程或最近 15 分钟的本机状态信号，漏发事件和未启用 Hook 时可能不完整或延迟，未知状态不会当作空闲。Antigravity 暂不能可靠识别运行中状态。笔记待办包括归档或来源缺失的笔记，共享笔记只计一次。

在支持当前应用识别的 Harness Desk 中，可将本工具选中的会话提供给桌面宠物；宠物仅查询笔记是否存在及未完成待办数量，不接收正文或附件。旧版宿主仍可正常使用会话工具。

Codex 已保存的侧边聊天按主会话缩进显示，可展开、收起和分别记笔记；搜索可匹配侧聊标题。主会话不在当前范围时侧聊单独显示。侧聊发现依赖 Codex 本地索引中的关联字段；临时且未保存的侧聊无法从本地历史恢复。Claude Desktop 存在可确认的本地父子关联时，会显示「子会话」或「侧聊」标记；缺失、冲突、已解除的关联保持独立显示。Claude 临时侧聊和后台子代理不会被猜测为已保存的侧聊。

视图偏好与阅读模式分别保存在 `~/.config/hmck/harness-sessions/settings.json`，独立版与 Desk 插件共用。Windows 独立版关闭窗口后驻留托盘，单击恢复。右键可切换视图、从「继续阅读」打开最近五条未归档会话，或彻底退出。菜单使用最近一次加载的目录，不会在托盘中预读消息。共享屏幕时请留意子菜单中的会话标题。

打开会话时先显示最新一页，页内从旧到新排列并定位到底部。点击顶部的 **加载更早消息** 向前翻页，保留当前阅读位置。切换最终消息与完整记录会重新定位到最新内容。Codex 最终消息先取 5 轮，完整记录先取 40 项，逐项接口不可用时取 3 轮。Claude 和 Antigravity 默认取最近 20 条最终消息或 40 条完整记录，每页按 4 MiB 预算在行边界停止，单行上限 16 MiB。过程记录过多时，一页可能没有最终消息，可以继续向前加载。

支持查看工具调用、文件变更和 Git 工作树。浏览时仅读取本地历史，不会向 Agent 发送提示词。打开插件时默认浏览全部项目。若 Desk 选有项目，搜索框下方可切换当前项目与全部项目。页脚只统计当前筛选范围内已载入的记录，项目默认展开前 5 条，可继续展开。

| 来源 | 列表与阅读 |
| --- | --- |
| Codex | 只读查询 `$CODEX_HOME/state_5.sqlite` 中未归档的主会话元数据，默认目录为 `~/.codex`。结合 `.codex-global-state.json` 中当前用户的项目映射、置顶、项目内排序和侧栏偏好，识别自定义分区及 Git 工作树。数据库缺失或结构不兼容时回退到官方 [App Server](https://developers.openai.com/codex/app-server/)。正文、归档和详情仍经本机 Codex CLI 读取。 |
| Claude Code | 使用 Claude Agent SDK 列出本地会话元数据，按返回的工作目录分别归组，不继承 Codex 父目录。按需反向读取 `$CLAUDE_CONFIG_DIR/projects`（默认 `~/.claude/projects`）下的对应日志。 |
| Antigravity | 从 `~/.gemini/config/projects` 读取原生项目 ID 和全部根目录，参考本机 Antigravity 的 `app_storage.json` 置顶与排序设置。桌面索引外的 CLI 和额外日志单列为“其他本地记录”。读取 `~/.gemini/{antigravity,antigravity-cli,antigravity-insiders}` 下的 `conversation_summaries.db` 和 `brain/<id>/.system_generated/logs/transcript_full.jsonl`，兼容 `transcript.jsonl`。记录按需分段读取，只有索引的记录标注“摘要”。仅 CLI 来源可使用 `agy --resume`，桌面会话不自动转交 CLI。 |

Codex 和 Antigravity 的内部索引可能随客户端版本变化。Codex 实时状态取决于本机 App Server 可见范围，独立进程可能看不到桌面端正在运行的轮次。下面的可选 Hook 可补充状态。云端记录、仅有加密文件的记录和子代理内部线程不保证可见。

```powershell
node cli.cjs list --agent antigravity --json
node cli.cjs read --agent antigravity --id "会话ID" --final --json
```

TUI 按 `g` 选择 Antigravity，回车从最新一页打开。CLI 使用 `read --latest` 读取最新一页，继续使用该选项并传入 `--cursor` 可读取更早内容。省略 `--latest` 时保留原有从头读取的脚本行为。项目筛选保留原始工作树路径，以便在原位置继续会话。

### 会话笔记

- 打开 Codex、Claude Code 或 Antigravity 会话，点右上角的侧栏按钮，在「笔记」和「详情」之间切换。右栏可拖动，窄窗口中覆盖阅读区。Git 分支可以复制，归档和关联清理位于更多菜单。
- 在「会话设置」关闭「默认显示会话内容」后，打开会话时先显示笔记与详情；需要阅读记录时可展开会话内容。会话内容也可单独收起，收起右栏时会恢复会话内容；设置由独立版和 HD 插件共用。
- 消息悬停时可以摘录全文或选中的部分，也可加入待办。「回到原文」会按需读取历史页。原文不可用或存在歧义时保留摘录。只有摘要的会话也可以记笔记。
- 笔记直接以 Markdown 保存，编辑时实时显示标题、强调、列表、待办、表格和本地图片。工具栏可切换源码和阅读视图。编辑内容自动保存，也可按 Ctrl + S 立即保存，按 Ctrl + Enter 在阅读与编辑间切换。行首输入 `[ ]` 可创建任务，代码和引用不计为个人待办。
- 默认只有空框和勾选框两种样式。单击复选框在「未完成」`- [ ]` 和「已完成」`- [x]` 之间切换。任务做到一半决定停止，或计划已经过时，可以点任务前的六点手柄，在「任务状态」气泡中选择「已取消」`- [-]`。任务原文和子项都会保留。单击带短横线的方框即可恢复为未完成。
- 「已取消」单独计数，不计入待办和完成率，也不会触发待办提醒或仅待办置顶。子任务保留各自状态。比如三项任务各处于一种状态，进度为「已完成 1 / 2 · 已取消 1」，只提醒一项。
- 在右侧切换到「关联」标签，可搜索添加会话，也可以把左侧会话拖到右侧面板，不限项目或 Agent。同一份笔记在左侧使用相同颜色和关联图标；关联后各会话共用正文、图片和待办，跨会话待办只显示一次。每份笔记至少保留一个会话；移除关联后，该会话从空白笔记开始，其余会话保留共享笔记。两个会话都有正文时，请先把内容整理到一份并清空另一份；关联时会保留两边已有的本地图片。手动复制其他旧版笔记里的摘录时，旧链接可能无法识别来源，可从原会话重新摘录。
- 「会话设置」可开启「置顶有笔记的会话」（默认关闭），在项目和最近更新视图的顶部显示。可进一步选择只置顶包含未完成待办的会话，或对每份共享笔记只置顶一个会话；后者按当前筛选范围内会话的最近更新时间选择。关闭置顶后会保留两个选项的设置。
- 选择会话后，在会话工具内按 F6 或 Shift + F6 在列表、会话内容和笔记之间切换焦点；笔记关闭时会打开。在会话正文按 Ctrl + Enter 可直接打开笔记编辑，搜索框等输入控件保留原本按键行为。焦点位于其他应用或 HD 终端时，这些快捷键不拦截。
- 编辑时可以拖动任务前的手柄或用方向键调整顺序。同一列表和层级内，子任务与说明随父项一起移动。按 Esc 取消拖拽，按 Ctrl + Z 撤销更改。阅读模式下任务为只读。
- 聚焦任务手柄后，按空格键打开状态气泡，方向键选择，Enter 确认，Esc 关闭。长按手柄约 0.7 秒可复制任务内容，也可聚焦手柄后按 Enter；复制父任务时包含其说明和子任务，保留 Markdown 格式。移动或松开手柄会取消尚未触发的复制。
- 默认在编辑器切换任务状态时，将同一连续待办块、同一级的待办排在「已完成」和「已取消」之前。两个分组内部保留原有顺序。空行或普通列表项分隔的块互不影响。收起已结束的任务时，会保留仍有待办子项的父任务。整块都已结束时，保留首行供展开。
- 左上角「会话设置」可关闭全局自动排序，独立版和 HD 插件共用设置。编辑时还可为每块单独选择「跟随全局、开启或关闭」。块级设置以 `<!-- harness-sessions:task-sort=on -->` 或 `off` 注释随 Markdown 保存，在源码模式可见。更改设置不会批量重排已有笔记，结构无法安全调整时保留原顺序。
- 用 Ctrl + V 粘贴截图，或上传 PNG、JPEG、WebP（每张最多 8 MB）。在阅读或实时编辑时右键图片，选择「复制图片」即可粘贴到其他应用；JPEG 和 WebP 会复制为 PNG。编辑器显示本笔记中的附件，其他图片引用会保留在 Markdown 源码中。
- 左栏列表勾选图标打开跨会话待办。勾选会回写原笔记，点任务名可回到原笔记调整状态。「全部笔记」可查看已完成、已取消或已失去原会话的记录。搜索栏也匹配笔记文本。
- 数据保存在 `~/.config/hmck/harness-sessions/notes/`，包括关联索引 `links.json` 和笔记目录中的 `note.md`、`session.json`、`assets/`。原有会话键由 Agent 类型及原生会话 ID 计算，解除关联后的独立笔记使用新存储键。独立版与插件共享笔记；备份时应保留整个 `notes/` 目录。正文以本地明文存储，每篇最多 1 MB。归档、删除会话以及清理工作树均保留笔记和图片。请将需要保密的笔记目录纳入本机访问控制与备份范围。
- 砚青已开启且收到本轮结束事件时，点击提醒可直接进入笔记。没有待办后不再附加待办提示，普通完成和失败通知独立保留。没有任务的文字或图片笔记可标记已阅。

### 关联其他设备上的笔记

两端更新至 Harness Sessions 2.4.0、[Harness Connect 2.1.0](https://github.com/hongmengchen/harness-connect) 或更高版本并完成设备配对。在源端笔记的「关联 → 其他设备」中逐篇授权。访问端打开空白会话，在同一入口查看并关联共享笔记。

同一篇笔记在各端的关联列表里有同一个彩色短编号，可用编号搜索。再点「本机」添加会话，或把空白会话拖入笔记面板。解除一个关联只影响该会话。正文仍只保存在源设备，访问端的关联索引只记录引用。设备改名后列表自动更新，无需重新配对。已有的远程关联在第一次成功打开后补上标识。

### 砚青会话提醒

在 Harness Desk 中启用桌面助手和会话插件。收到提问、授权请求、本轮结束或执行失败的气泡后，点击即可在会话插件中阅读对应会话。请在原 Agent 中答复或审批。执行失败以轮次结果为准，单次工具失败不会触发整轮失败提醒。中断会单独标识。

- **Claude Code** 在左栏选择 Claude Code，点「安装状态 Hook」并确认。需要本机 Node.js。按 [Claude Code Hooks](https://code.claude.com/docs/en/hooks) 合并 `$CLAUDE_CONFIG_DIR/settings.json`（默认 `~/.claude/settings.json`），已有文件会备份为 `settings.json.hmck-*.bak`。用 `/hooks` 核对后开启新会话。可从同一处移除，仅注销本工具的配置。
- **Codex** 按下方说明启用。砚青启用时，会话插件还会只读查询近期轮次的状态与时间，补充失败、结束及中断信号。索引不可用时仍可接收 Hook 事件。
- 本地 Hook 按会话保存最新状态，Windows 目录为 `%LOCALAPPDATA%/hmck/harness-sessions/{claude,codex,antigravity}-events`。快照不含正文、命令或报错内容，不会批准操作。提醒取决于 Agent 版本及实际发出的事件，Antigravity 可在侧栏手动安装 [Stop Hook](https://antigravity.google/docs/hooks/)，写入前确认并备份 ~/.gemini/config/hooks.json。只接收带根会话 ID 且完全空闲的主会话结束事件。旧版缺少字段时仍可使用应用内待办。

### 可选的 Codex 状态 Hook

桌面版启动或在 Harness Desk 1.4+ 启用会话插件时，会为已有 Codex 用户自动注册 6 个状态 Hook。只运行 CLI 不会自动注册。左栏选择 **Codex** 可查看官方识别状态。主动移除后不会再次自动安装，可通过 **安装状态 Hook** 恢复。需要本机 Node.js。先核对确认框里的配置位置和命令，安装后用 Codex 的「钩子」页面或 CLI `/hooks` 审核各项，再打开新会话。已写入配置不代表已受信任。移除时在同一位置点 **移除状态 Hook**。如果以前手工配置过同类脚本，先核对旧条目，避免重复触发。

- 按 [Codex Hooks](https://developers.openai.com/codex/hooks/) 合并 `$CODEX_HOME/hooks.json`（默认为 `~/.codex/hooks.json`）。已有文件在同一目录备份为 `hooks.json.hmck-*.bak`。脚本放在 `~/.config/hmck/harness-sessions/hooks/`，移除只注销本工具的条目。不会改动 `config.toml` 或替用户信任 Hook。
- 参考 [Orca 的事件定义](https://github.com/stablyai/orca/blob/3036a454f60e16560d92ad4f272aac81b6c072ce/src/main/codex/hooks/definitions/codex-hook-definition.ts) 和 [轮次处理](https://github.com/stablyai/orca/blob/3036a454f60e16560d92ad4f272aac81b6c072ce/src/shared/agent-hook-listener/providers/codex/codex-events.ts)。用 `UserPromptSubmit`、`PermissionRequest`、`PreToolUse`（仅 `request_user_input`）、`PostToolUse`（异步）、`Stop`、`Interrupt` 更新状态。忽略带子代理标识的事件和已识别的旧轮次回调。无本地 HTTP 服务，不依赖 Orca。
- 只在 `%LOCALAPPDATA%/hmck/harness-sessions/codex-events` 按会话 UUID 保存状态、提问标记、时间和轮次 UUID。不保存命令、正文、目录或审批内容，不参与审批决策。信号 15 分钟后过期；客户端漏发、并发工具或超长任务可能导致显示滞后。处理中或等待中的近期信号将阻止会话变更，信号缺失不会替代官方状态核对。

### 安装和更新

Agent 图标仅标识数据来源。Codex 使用 OpenAI.Codex 官方 Windows 包的 Square44x44Logo，另两个来自 [Claude](https://claude.com/icon.png) 和 [Google Antigravity](https://antigravity.google/assets/image/antigravity-logo.png)。品牌及图标归各自权利人所有，项目 MIT 许可不涵盖这些标识。

在最新版本的 Assets 中选择名称含 `Setup` 的 `.exe`，安装到当前账户，从开始菜单打开。在设置中选择外观、检查更新和下载新版本。可从 Windows 已安装的应用中卸载。Release 同时包含 SHA256SUMS.txt 和供 Desk 自动加载的插件包。

独立版和 Desk 插件运行同一套页面与后台，共用 `~/.config/hmck/harness-sessions/settings.json`。同一用户的两个入口连接同一命名管道，插件版本不一致时请完全退出另一应用后重试。原 Desk 阅读模式在升级宿主后首次打开会话插件时导入，已有新设置优先。

## 开发

### 会话 v2

桌面端使用 Rust、Tauri 2 和 TypeScript。需要 Windows x64、Node.js 24 与 pnpm 11.27.0。在本仓执行 `pnpm install --frozen-lockfile` 和 `pnpm run plugin:v2`。原生服务使用 Rust。会话列表会保留正在阅读的顺序，点击更新提示后显示新会话。插件接口和共享组件从 [Harness Core 的桌面技术栈说明](https://github.com/hongmengchen/harness-core/blob/main/v2/STACK.md) 同步。完整打包和隔离测试按 [v2 构建指南](https://github.com/hongmengchen/harness-core/blob/main/v2/BUILD.md) 执行。

### 旧版 Electron 兼容构建

桌面运行代码由锁定版本的 Harness Core 生成。修改项目分组和会话树时请编辑 `src/session-tree.ts`。

CI 使用 Rust 编译日志定位模块。在本地首次安装 Rust 后执行 `rustup target add wasm32-unknown-unknown`，在 `pnpm install --frozen-lockfile` 后运行 `pnpm run build:index`。修改 `native/line-index` 后重新编译，运行 `node scripts/bench-index.cjs` 比较定位耗时。没有编译产物时自动使用 Node 原生查找。

Windows x64，Node.js 24。依次执行 `pnpm install --frozen-lockfile`、`pnpm test`、`pnpm run build`、`pnpm run test:ui`、`pnpm run smoke`，然后用 `pnpm start` 打开。`pnpm run dist` 生成安装包，`pnpm run plugin` 只打包插件。版本写入 package.json 和 plugin.json，同步锁文件。推送对应 v 版本标签触发 Windows 测试与发布。

业务代码在 src 和 electron，runtime 是宿主协议 v1 的独立运行层快照。插件协议见 [开发指南](https://github.com/hongmengchen/harness-desk/blob/main/PLUGINS.md)。

## 构建依赖

使用 Node.js 24 和 pnpm 11.27.0，保留仓库的 pnpm-workspace.yaml。项目显式声明所需的 peer 依赖，跳过未使用的 Squirrel.Windows 打包链。lockfile 固定 NSIS 使用的 ASAR、glob、tar 和 minimatch 修复版本。升级 electron-builder 时复核 overrides 和应用所需的 peer 依赖，运行 `pnpm audit` 和 Windows 工作流。该工作流会校验 latest.yml 中的版本、安装包名称与 SHA512 以及增量更新文件。

## 关联清理

在 Harness Desk 1.4+ 同时启用本插件和 Git Branch Manager 1.4+ 后，可从会话详情选择「关联清理」。核对共享会话、仓库、分支和工作树后再确认。默认归档，永久删除需单独确认。Codex 归档也可能移除托管工作树。分支已切换、共享资源未全选、状态不明和只读会话会阻止关联删除。

## 归档、恢复和删除

桌面独立版和 Harness Desk 插件共用这套操作。选择会话并点击 **归档**，核对来源、标题、工作目录和完整会话 ID。点击左栏刷新旁的 **已归档** 可查看记录并选择 **恢复**。归档保留历史，不能替代备份。

仅已归档的 Codex 和 Claude Code 会话可以 **永久删除**。两次系统确认均默认取消。永久删除不可撤销，会影响关联子会话。操作前请先在原应用结束相关任务，独立进程无法可靠获知其他客户端的所有活动。核对不通过、接口不兼容或结果不明确时请刷新并在原应用检查，程序不会自动重试或自行清理文件。

- [Codex App Server](https://developers.openai.com/codex/app-server/) 使用 `thread/archive`、`thread/unarchive` 和 `thread/delete`。归档可能同时归档子会话，恢复主会话不保证恢复全部子会话。
- [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/typescript) 使用项目目录和完整 ID 调用 `archiveSession`、`unarchiveSession` 和 `deleteSession`。永久删除需要本机 Claude CLI 核对运行状态。
- [Antigravity](https://antigravity.google/docs/cli/conversations/) 的清理命令可能连同子会话和压缩备份一起删除，未找到对应恢复接口。工具只提供指引，CLI 记录可使用 `agy conversations clean --dry-run <完整 ID>` 预览范围。请在原应用核对后处理。

不提供批量删除、CLI 无交互删除或自动清理 Git 分支及工作树。

## 独立应用跳转

Windows 独立版可以接收 Skill Stats 发起的本机会话跳转。两款独立应用需更新至支持此功能的版本。跳转只读取所选会话，不会向 Agent 发送消息。

## 相关项目

[Harness Desk](https://github.com/hongmengchen/harness-desk) · [Git Branch Manager](https://github.com/hongmengchen/git-branch-manager) · [Skill Stats](https://github.com/hongmengchen/skill-stats)

## 开源许可

本项目采用 [MIT License](LICENSE)。笔记实时编辑使用 [CodeMirror](https://codemirror.net/) 和 [live-markdown-core](https://github.com/getlatentic/live-markdown)。第三方依赖遵循各自的许可证，插件包内附带编辑器和 Markdown 解析器的许可文件。

发布统一使用 [Release channels](.github/workflows/release.yml)。参见 [渠道和版本规则](https://github.com/hongmengchen/harness-desk/blob/main/distribution/README.md)。

会话详情的“更多操作”可将当前会话目录（优先使用关联工作树）在文件管理器、终端或 VS Code 中打开。切换会话后笔记默认显示预览；未完成的编辑仍会按原有机制保存。此功能目前支持 Windows。
