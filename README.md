# opencode-goal

中文版本 README。English version: [README.en.md](README.en.md)

opencode 持久化自主目标插件。agent 会在后台持续执行 `/goal` 设定的目标，直到完成、暂停、清除或预算耗尽。

![goal 界面](./imgs/goal%20界面.png)

## 安装

### 本地构建

```bash
git clone <repo>
cd opencode-goal
bun install
bun run build
```

复制 Server 插件到 `plugins/`，在 `tui.json` 注册 TUI 插件：

```bash
cp dist/opencode-goal.js ~/.config/opencode/plugins/
cp dist/opencode-goal-tui.tsx ~/.config/opencode/plugins/
```

```json
// ~/.config/opencode/tui.json
{
  "plugin": [
    "./plugins/opencode-goal-tui.tsx"
  ]
}
```

Server 插件由 opencode 自动从 `plugins/` 目录加载，无需额外配置。

## 架构

双插件模式：

| 插件 | 文件 | 职责 |
|---|---|---|
| Server | `src/index.ts` | 工具注册、命令处理、事件监听、状态持久化、TUI 状态同步 |
| TUI | `src/tui.tsx` | 侧边栏交互按钮、keymap 命令层、状态面板 |

### 关键文件

| 文件 | 职责 |
|---|---|
| `state.ts` | `.opencode-goal/sessions/<sessionID>.json` 持久化（按 session 隔离） |
| `command.ts` | `/goal` 子命令解析（set/status/pause/resume/clear/statusbar） |
| `tracker.ts` | tokenDeltaFromUsage（token 增量计算） |
| `prompt.ts` | 续行/预算限制/暂停/清除提示模板 |
| `format.ts` | Token/时间/状态行格式化 |

## 用法

### 方式一：侧边栏交互（推荐，零 agent turn）

设置 goal 后，侧边栏自动显示交互按钮：

- **Active** 状态：显示 `pause` 按钮
- **Paused** 状态：显示 `resume` 按钮
- 非 Complete 状态：显示 `clear` 按钮

点击按钮直接操作，不触发 agent turn，不消耗 token。

### 方式二：Command Palette（推荐，零 agent turn）

在 command palette 中搜索以下命令：

| 命令 | Slash | 说明 |
|---|---|---|
| Goal: Pause | `/goal-pause` | 暂停当前目标 |
| Goal: Resume | `/goal-resume` | 恢复暂停的目标 |
| Goal: Clear | `/goal-clear` | 清除当前目标 |
| Goal: Status | `/goal-status` | 查看当前目标状态 |

这些命令通过 `api.keymap.registerLayer` 注册，不经过 server command 路径，零 agent turn。

### 方式三：`/goal` 命令（保留，set 需要 agent turn）

```
/goal improve benchmark coverage until the suite has strong evidence
/goal --tokens 50k finish the migration and verify tests
/goal status
/goal pause
/goal resume
/goal clear
/goal statusbar on|off
```

- `/goal set`：正常触发 agent turn（设计意图）
- `/goal status/pause/resume/clear/statusbar`：仍可用，但会触发一个 agent turn（steering noop fallback）

agent 也可通过 `set_goal` 工具从自然语言设置目标。

## 命令参考

| 命令 | 说明 |
|---|---|
| `/goal <objective>` | 设置或替换目标 |
| `/goal --tokens N <objective>` | 设置目标并指定 token 预算 |
| `/goal status` | 查看当前目标 |
| `/goal pause` | 暂停自动续行（不清除目标） |
| `/goal resume` | 恢复暂停的目标 |
| `/goal clear` | 清除目标 |
| `/goal statusbar on\|off` | 显示/隐藏侧边栏状态面板 |

## 工具

| 工具 | 可用条件 | 说明 |
|---|---|---|
| `set_goal` | 始终可用 | 从自然语言设置目标 |
| `get_goal` | 始终显示 | 读取当前目标 |
| `update_goal` | 始终显示 | 仅接受 `status=complete` |

工具 description 始终显示（`tool.definition` hook 无 session 上下文，无法按 session 判断），实际执行时会检查当前 session 的 goal 状态。

## 行为细节

### 双路径架构

opencode 的 command 执行流程中，`prompt()` 会被无条件调用，无法阻止 agent turn。因此采用双路径设计：

| 路径 | 触发方式 | Agent Turn | 说明 |
|---|---|---|---|
| **TUI 路径** | 侧边栏按钮 / command palette | **零** | 直接写 state + toast + promptAsync 同步 server |
| **Command 路径** | `/goal pause` 等 | 1（steering noop） | 保留为 fallback，agent 收到 noop 后做简短响应 |

### TUI → Server 状态同步

TUI 操作后通过 `api.client.session.promptAsync` 发送 `[goal-sync:{action,goal}]` 格式消息：

1. TUI 直接写 state 文件 + toast 反馈
2. TUI 发送 `[goal-sync:...]` 消息到 server
3. Server 的 `chat.message` hook 拦截，更新内存中的 `sessions` Map
4. 消息内容替换为 agent 可理解的 prompt（pause → `goalPausedPrompt`，resume → `continuationPrompt`，clear → `goalClearedPrompt`），标记 `synthetic: true`
5. resume 操作：`noReply=false`，触发 agent continuation；其他操作：`noReply=true`，不触发 agent turn

### 原生命令注册
Server 插件通过 `config` hook 将 `/goal` 注册为 opencode 原生命令（`template: "$ARGUMENTS"`），TUI 自动在 `/` autocomplete 中显示。`command.execute.before` hook 处理实际逻辑。

### Session 隔离
每个 session 拥有独立的 goal 状态，存储在 `.opencode-goal/sessions/<sessionID>.json`。不同 session 之间的目标互不影响。

### 续行循环
`session.idle` → 用 `now - goal.updatedAt` 计算耗时 → 累加 `timeUsedSeconds` → 检查 budget → 持久化 state → `promptAsync` 注入续行/预算限制提示。`queueMicrotask` 防止重入。

### 时间追踪
`updatedAt` 标记"上次结算时间点"，仅在结算时更新（idle/pause/clear/complete/session.created），不在 `message.updated` 中更新。每次结算计算 `now - updatedAt` 累加到 `timeUsedSeconds`，然后 `updatedAt = now`。pause 时先结算再更新 `updatedAt`，resume 时只更新 `updatedAt`（不累加时间），确保暂停期间不计入工作时间。

侧边栏在 `active` 状态下实时估算显示：`timeUsedSeconds + (Date.now() - updatedAt) / 1000`，1 秒轮询刷新。

### Token 追踪
`message.updated` 事件中取 role 为 `assistant` 的消息，从 `tokens` 字段提取 `totalTokens` 或 `input+output`，累加到 `goal.tokensUsed`。超 budget 则标记 `budget_limited`。

### 状态持久化
路径：`${projectDirectory}/.opencode-goal/sessions/<sessionID>.json`。同步写（set/pause/resume/clear/complete/session.created/idle），100ms 防抖异步写（message.updated 高频更新）。

### Session 重新加载
新 session 创建时，如果发现 goal 状态为 `active`，自动标记为 `paused`，需要用户手动 `/goal resume` 或点击侧边栏 `resume` 按钮。

### promptAsync
通过 `client.session.promptAsync` 注入指令给 agent。支持 `noReply` 参数：`noReply=true` 时注入上下文但不触发 agent turn（steering 消息）。catch 块静默忽略错误。

## 侧边栏状态面板

在 opencode 侧边栏中显示当前 session 的 goal 状态：

- **Active** — 绿色，显示目标摘要、实时用时/token 用量、`pause` 按钮
- **Paused** — 黄色，显示 `resume` 按钮
- **Budget Limited** — 红色
- **Complete** — 青色

非 Complete 状态显示 `clear` 按钮。无目标时不显示面板。`/goal statusbar off` 可隐藏面板。

面板通过 `sidebar_content` slot 注册，使用 `api.route.current` 获取当前 session ID，每 1 秒轮询 + `message.updated` 事件触发刷新。`active` 状态下实时估算工作时间显示。

## 构建

```bash
bun run build    # 输出 dist/opencode-goal.js + dist/opencode-goal-tui.tsx
```

- Server 插件：`bun build`，target=bun，`@opencode-ai/plugin` 标记为 external
- TUI 插件：`esbuild`，`--jsx=preserve` 保留原始 JSX（由 opencode 的 bun runtime 编译），external `@opentui/core` `@opentui/solid` `solid-js` `@opencode-ai/plugin`

## License

MIT
