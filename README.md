<p align="center">
  <img src="assets/icon.png" width="88" height="88" alt="Harness Sessions Logo">
</p>

<h1 align="center">Harness Sessions</h1>

<p align="center">按项目搜索和阅读本机的 Codex、Claude Code 与 Antigravity 会话。</p>

<p align="center">
  <a href="https://github.com/hongmengchen/harness-sessions/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/hongmengchen/harness-sessions?color=08796f&amp;label=release"></a>
  <a href="https://github.com/hongmengchen/harness-sessions/actions/workflows/ci.yml"><img alt="Windows CI" src="https://github.com/hongmengchen/harness-sessions/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-08796f"></a>
</p>

<p align="center">
  <a href="https://github.com/hongmengchen/harness-sessions/releases/latest"><strong>下载 Windows x64 安装包</strong></a> · <a href="https://github.com/hongmengchen/harness-desk">在 Harness Desk 中使用</a> · <a href="https://github.com/hongmengchen/harness-sessions/issues/new/choose">反馈问题</a> · <a href="CONTRIBUTING.md">参与贡献</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/preview-dark.png">
  <img src="docs/preview.png" width="100%" alt="Harness Sessions · 按项目检索会话与阅读最终消息（示例数据）">
</picture>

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

在左栏选择 **按项目** 或 **最近更新**。按项目时每组默认展示五条，可展开更多。最近更新把当前范围内已加载的各 Agent 会话按时间倒序显示，标题下方是所属项目。两种视图共用搜索、Agent 和项目筛选，右侧保留正在阅读的内容。右侧时间按分钟、小时或天显示，悬停查看具体日期。更早的历史可在列表底部继续加载。

视图偏好与阅读模式分别保存在 `~/.config/hmck/harness-sessions/settings.json`，独立版与 Desk 插件共用。Windows 独立版关闭窗口后驻留托盘，单击恢复。右键可切换视图、从「继续阅读」打开最近五条未归档会话，或彻底退出。菜单使用最近一次加载的目录，不会在托盘中预读消息。共享屏幕时请留意子菜单中的会话标题。

支持分页浏览、切换最终消息与完整记录、查看工具调用、文件变更和 Git 工作树。程序只读取本地历史，不会向 Agent 发送提示词。打开插件时默认浏览全部项目。若 Desk 选有项目，搜索框下方可切换当前项目与全部项目。页脚只统计当前筛选范围内已载入的记录，项目默认展开前 5 条，可继续展开。

| 来源 | 列表与阅读 |
| --- | --- |
| Codex | 只读查询 `$CODEX_HOME/state_5.sqlite` 中未归档的主会话元数据，结合桌面项目分配和 Git 工作树指针归组。数据库缺失或结构不兼容时回退到官方 [App Server](https://developers.openai.com/codex/app-server/)。正文、归档和详情仍经本机 Codex CLI 读取。 |
| Claude Code | 使用 Claude Agent SDK 分页读取。 |
| Antigravity | 读取 `~/.gemini/{antigravity,antigravity-cli,antigravity-insiders}` 下的 `conversation_summaries.db` 和 `brain/<id>/.system_generated/logs/transcript_full.jsonl`，兼容 `transcript.jsonl`。记录按需分段读取，只有索引的记录标注“摘要”。仅 CLI 来源可使用 `agy --resume`，桌面会话不自动转交 CLI。 |

Codex 和 Antigravity 的内部索引可能随客户端版本变化。Codex 实时状态取决于本机 App Server 可见范围，独立进程可能看不到桌面端正在运行的轮次。下面的可选 Hook 可补充状态。云端记录、仅有加密文件的记录和子代理内部线程不保证可见。

```powershell
node cli.cjs list --agent antigravity --json
node cli.cjs read --agent antigravity --id "会话ID" --final --json
```

TUI 按 `g` 选择 Antigravity。项目筛选保留原始工作树路径，以便在原位置继续会话。

### 可选的 Codex 状态 Hook

默认不安装。列表及项目识别无需 Hook。按 [Codex Hooks 文档](https://developers.openai.com/codex/hooks/) 将 `electron/codex-hook.cjs` 复制到一个长期保留的本地目录，在已有的 `$CODEX_HOME/hooks.json` 的 `hooks` 对象中合并以下事件。把示例中的脚本路径换成实际绝对路径，保留其他已有配置。使用支持对应事件的 Codex 版本，在 Codex 中审核并启用。移除这些条目即可停用。

```json
{
  "hooks": {
    "UserPromptSubmit": [{"hooks":[{"type":"command","command":"node C:/Tools/harness-sessions/codex-hook.cjs"}]}],
    "Stop": [{"hooks":[{"type":"command","command":"node C:/Tools/harness-sessions/codex-hook.cjs"}]}],
    "Interrupt": [{"hooks":[{"type":"command","command":"node C:/Tools/harness-sessions/codex-hook.cjs"}]}]
  }
}
```

脚本只在 `%LOCALAPPDATA%/hmck/harness-sessions/codex-events` 中按会话 UUID 覆盖保存最近的状态、时间和可用的轮次 UUID。它不保存提示词、回复或路径，不联网。15 分钟以上的信号不再作为实时状态使用，文件可自行删除。没有收到结束事件时可能短暂显示“处理中”。

Agent 图标仅标识数据来源。Codex 使用 OpenAI.Codex 官方 Windows 包的 Square44x44Logo，另两个来自 [Claude](https://claude.com/icon.png) 和 [Google Antigravity](https://antigravity.google/assets/image/antigravity-logo.png)。品牌及图标归各自权利人所有，项目 MIT 许可不涵盖这些标识。

在最新版本的 Assets 中选择名称含 `Setup` 的 `.exe`，安装到当前账户，从开始菜单打开。在设置中选择外观、检查更新和下载新版本。可从 Windows 已安装的应用中卸载。Release 同时包含 SHA256SUMS.txt 和供 Desk 自动加载的插件包。

独立版和 Desk 插件运行同一套页面与后台，共用 `~/.config/hmck/harness-sessions/settings.json`。同一用户的两个入口连接同一命名管道，插件版本不一致时请完全退出另一应用后重试。原 Desk 阅读模式在升级宿主后首次打开会话插件时导入，已有新设置优先。

## 开发

Windows x64，Node.js 24。依次执行 `npm ci`、`npm test`、`npm run build`、`npm run test:ui`、`npm run smoke`，然后用 `npm start` 打开。`npm run dist` 生成安装包，`npm run plugin` 只打包插件。版本写入 package.json 和 plugin.json，同步锁文件。推送对应 v 版本标签触发 Windows 测试与发布。

业务代码在 src 和 electron，runtime 是宿主协议 v1 的独立运行层快照。插件协议见 [开发指南](https://github.com/hongmengchen/harness-desk/blob/main/PLUGINS.md)。

## 构建依赖

使用 Node.js 24 和 npm，保留仓库的 .npmrc。项目显式声明所需的 peer 依赖，跳过未使用的 Squirrel.Windows 打包链。lockfile 固定 NSIS 使用的 ASAR、glob、tar 和 minimatch 修复版本。升级 electron-builder 时复核 overrides 和应用所需的 peer 依赖，运行 `npm audit` 和 Windows 工作流。该工作流会校验 latest.yml 中的版本、安装包名称与 SHA512 以及增量更新文件。

## 相关项目

[Harness Desk](https://github.com/hongmengchen/harness-desk) · [Git Branch Manager](https://github.com/hongmengchen/git-branch-manager) · [Skill Stats](https://github.com/hongmengchen/skill-stats)

## 开源许可

本项目采用 [MIT License](LICENSE)。第三方依赖遵循各自的许可证。

发布统一使用 [Release channels](.github/workflows/release.yml)。参见 [渠道和版本规则](https://github.com/hongmengchen/harness-desk/blob/main/distribution/README.md)。
