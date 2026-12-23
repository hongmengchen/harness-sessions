# AGENTS.md

## 隐私与脱敏要求

- 本仓库为公开开源项目。**禁止**在源码、UI 占位符、默认配置、注释、测试样例、文档或提交信息中写入任何真实公司域名、内部地址、仓库/集群/账号 ID、真实用户名、Token 或本机路径（如 `C:\Users\<真实用户名>`）。
- 占位符统一使用通用示例：`https://vault.example.com`、`https://gitlab.example.com`、`your-username`、`<mount>/creds/<role>`。
- 用户的凭据与个人配置只存放在其本机配置目录，永不入库、永不回显原始 Token 或密码。
- 提交前运行脱敏扫描（通用规则 + 私有词表；词表放在 `~/.config/hmck/privacy-denylist.txt`，**不要入库**）：

  ```powershell
  node ..\harness-core\v2\privacy-scan.cjs .                      # 全部已跟踪文件
  node ..\harness-core\v2\privacy-scan.cjs . --diff origin/main   # 仅本次新增行
  ```

- 测试里需要的假凭据，请写入仓库根目录 `.privacy-allow`（`text:<片段>`），不要放宽扫描规则。

## 插件契约（HD v2）

- 前端 `window.desk.invoke('x')` 调用的每个方法，必须同时出现在 `v2/plugin.json` 的 `methods`（需要串行的还要在 `contributes.serial`），并在后端有真实实现。三者不一致会被 `preflight` 拦截。
- 后端不允许新增“直接返回常量”的空实现（`Ok(json!(true))`、`[]`、`null`）。确实暂缓的，必须在该分支上一行写 `// stub: 原因`，并登记到 `harness-core/v2/contract-baseline.json`。
- 插件 GUI 运行在 `sandbox="allow-scripts allow-same-origin"` 的 iframe 中（无 `allow-forms`）：**禁止** `<form>` / `type="submit"`，统一用 `type="button"` + `onClick`（输入框配合 `Enter`）。
- 修改 `Cargo.toml` 后必须提交同步的 `Cargo.lock`（发布构建使用 `--locked`）。
- 发版前先跑静态预检（秒级，无需编译）：

  ```powershell
  node ..\harness-core\v2\preflight.cjs --root ..
  ```

## 会话工具约束

- **不得修改** Codex / Claude / Antigravity 的官方会话文件（归档、删除请在对应 Agent 官方界面完成）；本工具对它们只读。
- 笔记数据位于用户配置目录，格式必须保持向后兼容（`native/src/notebook.rs` 需与历史笔记互通）。
- 排障日志：`~/.config/hmck/v2/harness-sessions/debug.log`。新增 IPC 方法要写日志，高频成功调用不要刷屏。
- 不要在仓库根目录运行 native 后端（会在当前目录写出 `settings.json`，已加入 `.gitignore`）。
