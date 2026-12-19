# Harness Sessions v2 服务

独立窗口和 HD 使用同一个业务层。v1 继续读取根目录的 `plugin.json` 并运行 Electron。打包 v2 时，Core 将 `v2/plugin.json` 放到包根目录，复制 `v2/service.cjs` 和共享的 `v2/server.cjs`，复用包含 Markdown 解析器、Claude SDK 和 `open-project.cjs` 的业务目录。开发时请对打包后的目录运行服务，源码目录没有共享的 server 文件。

## 配置和原生操作

- 设置、笔记、附件、Hook 脚本及状态快照使用 `HMCK_V2_ROOT/harness-sessions`。不从 v1 自动迁移偏好。v2 的 Codex `ensure` 只查询状态。三个 Agent 的 Hook 安装与移除均需要确认，遇到其他版本或配置目录管理的注册会保留原样。已发布的旧应用可能自行重写其 Agent Hook，切换前请先退出旧应用。
- 复制文字、PNG 和打开网址使用 `copy`、`copy-image` 和 `external`。操作前校验笔记附件和链接。桌面确认使用 `confirm`，取消返回 `{response:0}`。打开项目继续使用已编译的 Core 模块。
- `session-tray` 只发布最近五条未归档会话的必要字段。宿主可以回传 `session-view` 和 `external-session`。设置及笔记变更由原事件广播给已连接窗口。

## 砚青提醒

HD 后台每 5 秒调用一次 `session.alerts(sinceMs)`，传入上次轮询开始时的 Unix 毫秒时间，首次传 HD 启动时间。服务不自行启动轮询。此方法应由宿主后台调用，宿主应拒绝来自页面的同名请求，避免提前消费提醒。共享 worker 的业务回调不携带调用方身份。

返回数组，每项含 `title`、`message` 和 `data`。其中 `data.provider`、`data.id` 和 `data.status` 标识目标与状态。完成时若有未完成待办或未复核的纯笔记，会附带 `focusNote`、`count`。数据不包含会话标题、目录、消息、笔记内容或版本摘要。

只读取 v2 的三个状态目录及 Codex 只读 SQLite 轮次元数据。仅对完成的会话调用已有笔记提醒逻辑。首次排除历史快照，相邻轮询重叠 15 秒以接收延迟的 SQLite 结果，15 分钟前的信号过期。等待确认、失败、完成按此顺序最多返回 12 条。相同轮次的失败优先于普通结束。工作中和已中断不触发气泡。

纯笔记按共享笔记和内容版本在当前服务中去重，不写入已读标记。服务重启后若又有新一轮完成，未复核笔记可以再次提醒。无索引、无 Hook 或单条记录损坏时，其他可用来源仍然工作。

## 验证

Node 24 下准备项目依赖后运行 `node --test v2/*.test.cjs`。测试只使用临时数据、模拟原生动作及临时 SQLite。打包后可在 Core 的 `v2/verify.test.cjs` 中选择本工具，核对 ZIP、协议、双客户端共享和最后断开回收。
