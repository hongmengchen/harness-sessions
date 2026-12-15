# Harness Sessions

在一个窗口中只读浏览本地 Codex 和 Claude Code 会话。按项目筛选、搜索历史、分页阅读，切换最终消息和完整记录，查看工具调用、文件变更与 Git 工作树。需要对应 Agent 的本地历史，Codex 使用本机 CLI 的 app-server，Claude Code 使用 Claude Agent SDK。

[下载 Windows x64 安装包](https://github.com/hongmengchen/harness-sessions/releases/latest) · [Harness Desk](https://github.com/hongmengchen/harness-desk) · [MIT](LICENSE)

## 使用

运行 Setup 安装到当前账户，从开始菜单打开。在设置中选择外观、检查更新和下载新版本。可从 Windows 已安装的应用中卸载。Release 同时包含 SHA256SUMS.txt 和供 Desk 自动加载的插件包。

独立版和 Desk 插件运行同一套页面与后台，共用 `~/.config/hmck/harness-sessions/settings.json`。同一用户的两个入口连接同一命名管道，插件版本不一致时请完全退出另一应用后重试。原 Desk 阅读模式在升级宿主后首次打开会话插件时导入，已有新设置优先。

## 开发

Windows x64，Node.js 24。依次执行 `npm ci`、`npm test`、`npm run build`、`npm run smoke`，然后用 `npm start` 打开。`npm run dist` 生成安装包，`npm run plugin` 只打包插件。版本写入 package.json 和 plugin.json，同步锁文件。推送对应 v 版本标签触发 Windows 测试与发布。

业务代码在 src 和 electron，runtime 是宿主协议 v1 的独立运行层快照。插件协议见 [开发指南](https://github.com/hongmengchen/harness-desk/blob/main/PLUGINS.md)。第三方依赖按各自许可证分发。

## 构建依赖

使用 Node.js 24 和 npm，保留仓库的 .npmrc。项目显式声明所需的 peer 依赖，跳过未使用的 Squirrel.Windows 打包链。lockfile 固定 NSIS 使用的 ASAR、glob、tar 和 minimatch 修复版本。升级 electron-builder 时复核 overrides 和应用所需的 peer 依赖，运行 `npm audit` 和 Windows 工作流。该工作流会校验 latest.yml 中的版本、安装包名称与 SHA512 以及增量更新文件。
