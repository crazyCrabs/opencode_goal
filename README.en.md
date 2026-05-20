# opencode-goal

English version README. 中文版本: [README.md](README.md)

opencode persistent goal plugin. The agent continues executing the `/goal` objective in the background until it is completed, paused, cleared, or the budget is exhausted.

![Goal sidebar screenshot](./imgs/goal%20界面.png)

## Installation

### Local build

```bash
git clone <repo>
cd opencode-goal
bun install
bun run build
```

Copy the server plugin into `plugins/` and register the TUI plugin in `tui.json`:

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

The server plugin is automatically loaded from the `plugins/` directory by opencode, so no extra configuration is required.

## Architecture

Dual-plugin mode:

| Plugin | File | Responsibility |
|---|---|---|
| Server | `src/index.ts` | tool registration, command handling, event listening, state persistence, TUI state synchronization |
| TUI | `src/tui.tsx` | sidebar interaction buttons, keymap commands, status panel |

### Key files

| File | Responsibility |
|---|---|
| `state.ts` | persist `.opencode-goal/sessions/<sessionID>.json` (session-isolated) |
| `command.ts` | parse `/goal` subcommands (`set/status/pause/resume/clear/statusbar`) |
| `tracker.ts` | token increment calculation |
| `prompt.ts` | continuation/budget/pause/clear prompt templates |
| `format.ts` | format token/time/status lines |

## Usage

### Option 1: Sidebar interaction (recommended, zero agent turn)

After setting a goal, the sidebar shows interaction buttons automatically:

- **Active**: shows a `pause` button
- **Paused**: shows a `resume` button
- Non-complete status: shows a `clear` button

Clicking buttons operates directly without triggering an agent turn and without consuming tokens.

### Option 2: Command Palette (recommended, zero agent turn)

Search these commands in the command palette:

| Command | Slash | Description |
|---|---|---|
| Goal: Pause | `/goal-pause` | pause current goal |
| Goal: Resume | `/goal-resume` | resume paused goal |
| Goal: Clear | `/goal-clear` | clear current goal |
| Goal: Status | `/goal-status` | show current goal status |

These commands are registered through `api.keymap.registerLayer` and do not go through the server command path.

### Option 3: `/goal` command (fallback, set requires agent turn)

```
/goal improve benchmark coverage until the suite has strong evidence
/goal --tokens 50k finish the migration and verify tests
/goal status
/goal pause
/goal resume
/goal clear
/goal statusbar on|off
```

- `/goal set`: normally triggers an agent turn by design
- `/goal status/pause/resume/clear/statusbar`: still available, but triggers one agent turn as a fallback

The agent can also set goals from natural language via the `set_goal` tool.

## Command reference

| Command | Description |
|---|---|
| `/goal <objective>` | set or replace the goal |
| `/goal --tokens N <objective>` | set a goal with a token budget |
| `/goal status` | view current goal status |
| `/goal pause` | pause automatic continuation without clearing the goal |
| `/goal resume` | resume a paused goal |
| `/goal clear` | clear the goal |
| `/goal statusbar on\|off` | show/hide the sidebar status panel |

## Tools

| Tool | Availability | Description |
|---|---|---|
| `set_goal` | always available | set a goal from natural language |
| `get_goal` | always visible | read the current goal |
| `update_goal` | always visible | only accepts `status=complete` |

Tool descriptions are always visible because `tool.definition` hooks cannot access session context. Actual execution checks the current session goal state.

## Behavior details

### Dual-path architecture

The opencode command execution flow always calls `prompt()`, so the plugin cannot stop an agent turn. The dual-path design solves this:

| Path | Trigger | Agent Turn | Notes |
|---|---|---|---|
| **TUI path** | sidebar buttons / command palette | **zero** | writes state directly, shows toast, syncs server via `promptAsync` |
| **Command path** | `/goal pause` etc. | 1 (steering noop) | fallback path that uses a short noop response |

### TUI → Server state sync

After a TUI action, it sends `[goal-sync:{action,goal}]` via `api.client.session.promptAsync`:

1. TUI writes the state file and shows toast feedback
2. TUI sends a sync message to the server
3. Server `chat.message` hook updates in-memory session state
4. The message is replaced with an agent-understandable prompt and marked `synthetic: true`
5. resume uses `noReply=false` to continue the agent; pause/clear uses `noReply=true` to avoid an agent turn

### Native command registration

The server plugin registers `/goal` as a native opencode command (`template: "$ARGUMENTS"`) in the `config` hook, and handles logic in `command.execute.before`.

### Session isolation

Each session has its own goal state stored in `.opencode-goal/sessions/<sessionID>.json`. Different sessions do not share state.

### Continuation loop

On `session.idle`, the plugin computes elapsed time from `now - goal.updatedAt`, adds it to `timeUsedSeconds`, checks the budget, persists state, and injects continuation or budget-limit prompts via `promptAsync`. `queueMicrotask` prevents reentry.

### Time tracking

`updatedAt` marks the last settlement point and updates only during idle/pause/clear/complete/session.created. It is not updated during `message.updated`. The sidebar estimates active elapsed time as `timeUsedSeconds + (Date.now() - updatedAt) / 1000` with a 1-second refresh.

### Token tracking

The plugin reads assistant message token usage and adds it to `goal.tokensUsed`. Budget overrun marks `budget_limited`.

### State persistence

State files are stored in `.opencode-goal/sessions/<sessionID>.json`. Writes are synchronous for key transitions and debounced asynchronously for frequent `message.updated` events.

### Session reload

When a session reloads and finds an `active` goal, it is automatically marked `paused`. The user must manually resume with `/goal resume` or the sidebar button.

### promptAsync

`client.session.promptAsync` injects instructions to the agent. `noReply=true` injects context without triggering an agent turn.

## Sidebar status panel

The sidebar panel shows the current session goal status:

- **Active** — green, shows goal summary, live time/token usage, and a `pause` button
- **Paused** — yellow, shows a `resume` button
- **Budget Limited** — red
- **Complete** — cyan

Non-complete statuses also show a `clear` button. The panel uses the `sidebar_content` slot and refreshes on a 1-second timer plus `message.updated` events.

## Build

```bash
bun run build    # outputs dist/opencode-goal.js + dist/opencode-goal-tui.tsx
```

- Server plugin: `bun build`, target=bun, externalizes `@opencode-ai/plugin`
- TUI plugin: `esbuild` with `--jsx=preserve` to keep raw JSX for opencode bun runtime, externalizing `@opentui/core`, `@opentui/solid`, `solid-js`, and `@opencode-ai/plugin`

## License

MIT
