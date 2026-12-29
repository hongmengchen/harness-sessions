# 参与 Harness Sessions

## 反馈问题

先搜索 [已有议题](https://github.com/hongmengchen/harness-sessions/issues)，再选择 [问题反馈或功能建议](https://github.com/hongmengchen/harness-sessions/issues/new/choose)。请说明 Windows 版本、应用版本、复现步骤、实际结果和预期结果。

本仓库处理会话读取、搜索、分页或消息展示。请注明 Agent 类型和版本，使用虚构对话复现。涉及独立版与 Desk 插件联动时，请分别写出两个入口的版本。

请使用示例数据。公开提交前检查截图、日志和测试文件，移除真实会话、私有仓库地址、本机用户名、令牌及客户资料。请勿在公开议题中披露未修复漏洞的敏感细节。

## 开发与验证

1. Fork 仓库，从 `main` 创建分支，按 [README](README.md) 准备构建环境。
2. 让一次改动聚焦一个问题。修复缺陷时，尽量提供能复现问题的最小测试。
3. 在 Windows 上执行 `pnpm test`、`pnpm run build`、`pnpm run smoke`。使用脱敏样例分别验证 Codex 与 Claude Code 的读取。
4. 提交 Pull Request 时说明改动范围、验证结果和未覆盖的情况。界面改动请附浅色或深色截图。

[Windows 工作流](https://github.com/hongmengchen/harness-sessions/actions/workflows/ci.yml) 会在 Pull Request 中运行构建和测试。日常贡献无需修改发布版本号。
