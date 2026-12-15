<p align="center">
  <img src="assets/icon.png" width="88" height="88" alt="Harness Sessions Logo">
</p>

<h1 align="center">Harness Sessions</h1>

<p align="center">按项目搜索和阅读本机的 Codex 与 Claude Code 会话。</p>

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

## 使用

支持分页浏览、切换最终消息与完整记录、查看工具调用、文件变更和 Git 工作树。需要对应 Agent 的本地历史，Codex 使用本机 CLI 的 app-server，Claude Code 使用 Claude Agent SDK。

在最新版本的 Assets 中选择名称含 `Setup` 的 `.exe`，安装到当前账户，从开始菜单打开。在设置中选择外观、检查更新和下载新版本。可从 Windows 已安装的应用中卸载。Release 同时包含 SHA256SUMS.txt 和供 Desk 自动加载的插件包。

独立版和 Desk 插件运行同一套页面与后台，共用 `~/.config/hmck/harness-sessions/settings.json`。同一用户的两个入口连接同一命名管道，插件版本不一致时请完全退出另一应用后重试。原 Desk 阅读模式在升级宿主后首次打开会话插件时导入，已有新设置优先。

## 开发

Windows x64，Node.js 24。依次执行 `npm ci`、`npm test`、`npm run build`、`npm run smoke`，然后用 `npm start` 打开。`npm run dist` 生成安装包，`npm run plugin` 只打包插件。版本写入 package.json 和 plugin.json，同步锁文件。推送对应 v 版本标签触发 Windows 测试与发布。

业务代码在 src 和 electron，runtime 是宿主协议 v1 的独立运行层快照。插件协议见 [开发指南](https://github.com/hongmengchen/harness-desk/blob/main/PLUGINS.md)。

## 构建依赖

使用 Node.js 24 和 npm，保留仓库的 .npmrc。项目显式声明所需的 peer 依赖，跳过未使用的 Squirrel.Windows 打包链。lockfile 固定 NSIS 使用的 ASAR、glob、tar 和 minimatch 修复版本。升级 electron-builder 时复核 overrides 和应用所需的 peer 依赖，运行 `npm audit` 和 Windows 工作流。该工作流会校验 latest.yml 中的版本、安装包名称与 SHA512 以及增量更新文件。

## 相关项目

[Harness Desk](https://github.com/hongmengchen/harness-desk) · [Git Branch Manager](https://github.com/hongmengchen/git-branch-manager) · [Skill Stats](https://github.com/hongmengchen/skill-stats)

## 开源许可

本项目采用 [MIT License](LICENSE)。第三方依赖遵循各自的许可证。
