<!-- 由 scripts/user-theme-codegen.mjs 生成，禁止手改；源头 protocol/theme/user-theme-tokens.json 与 src/index.css，白名单版本 1 -->

# 主题 token 白名单与官方默认值

共 227 个变量。manifest 的 `tokens.light` / `tokens.dark` 只能写下表里的变量，
表外的会被丢弃并写进导入报告；`login.tokens` 只能写「登录页」列标了「可用」的。

- 值一律写字符串。颜色支持 `#rgb` / `#rrggbb` / `#rrggbbaa`、`rgb()` / `rgba()`、`hsl()` / `hsla()`、
  `transparent`、`color-mix(in srgb, 颜色 N%, 颜色)`（不能嵌套）和 `var(--白名单变量)`（不收回落值，不能成环）。
- 长度只收 `px`（宿主按范围校验）；百分比写 `40%`；数值写纯数字；阴影最多 3 层，偏移 ≤ 64px、模糊 ≤ 96px，
  阴影里的颜色用 `rgba(r, g, b, a)`。
- 默认值列是官方主题的取值：没写的变量就用它。「同浅色」表示深色没有单独声明。
  默认值里的 `rem` / `em` 和 `rgb(r g b / a)` 只是官方写法，主题里要换成 `px`（1rem = 16px）和
  `rgba(r, g, b, a)`。

取值必须单调不减的组（只比较主题写了的项）：

- `--radius-xs` ≤ `--radius-sm` ≤ `--radius-default` ≤ `--radius-md` ≤ `--radius-lg` ≤ `--radius-xl` ≤ `--radius-2xl` ≤ `--radius-3xl`

## 文字（`text`）

| 变量 | 类型 | 范围 | 登录页 | 浅色默认 | 深色默认 |
| --- | --- | --- | --- | --- | --- |
| `--fg` | 颜色 | — | 可用 | `#18181b` | `#d8d8de` |
| `--fg-secondary` | 颜色 | — | 可用 | `#3f3f46` | `#b4b4bd` |
| `--fg-muted` | 颜色 | — | 可用 | `#5f5f69` | `#9a9aa4` |
| `--fg-subtle` | 颜色 | — | 可用 | `#6c6c76` | `#8a8a94` |
| `--fg-link` | 颜色 | — | 可用 | `var(--brand-600)` | `#69a6ff` |
| `--fg-conversation-history-inactive` | 颜色 | — | 可用 | `#4d4d4d` | `#b3b3b3` |
| `--sidebar-fg` | 颜色 | — | 可用 | `#09090b` | `#ffffff` |
| `--sidebar-fg-hover` | 颜色 | — | 可用 | `#09090b` | `#ffffff` |
| `--sidebar-fg-active` | 颜色 | — | 可用 | `#09090b` | `#ffffff` |
| `--dropdown-fg` | 颜色 | — | 可用 | `var(--fg)` | 同浅色 |
| `--dropdown-fg-hover` | 颜色 | — | 可用 | `var(--fg-secondary)` | 同浅色 |
| `--dropdown-fg-active` | 颜色 | — | 可用 | `var(--fg)` | 同浅色 |

## 表面（`surface`）

| 变量 | 类型 | 范围 | 登录页 | 浅色默认 | 深色默认 |
| --- | --- | --- | --- | --- | --- |
| `--surface` | 颜色 | — | 可用 | `#ffffff` | `#09090b` |
| `--surface-elevated` | 颜色 | — | 可用 | `#f9fafb` | `#27272a` |
| `--surface-hover` | 颜色 | — | 可用 | `#f3f4f6` | `#3f3f46` |
| `--surface-active` | 颜色 | — | 可用 | `#e5e7eb` | `#27272a` |
| `--surface-overlay` | 颜色 | — | 可用 | `#ffffff` | `#27272a` |
| `--surface-card-control` | 颜色 | — | 可用 | `var(--surface-active)` | `#323238` |
| `--surface-overlay-card` | 颜色 | — | 可用 | `var(--chat-block-bg)` | `#303034` |
| `--surface-overlay-card-hover` | 颜色 | — | 可用 | `var(--chat-block-hover-bg)` | `#37373c` |
| `--surface-overlay-card-control` | 颜色 | — | 可用 | `var(--chat-block-inset-bg)` | `#3f3f46` |
| `--surface-overlay-card-control-hover` | 颜色 | — | 可用 | `var(--surface-active)` | `#4b4b52` |
| `--surface-app` | 颜色 | — | 可用 | `#f9fafb` | `#09090b` |
| `--surface-neutral` | 颜色 | — | 可用 | `#fafafa` | `#09090b` |
| `--surface-neutral-muted` | 颜色 | — | 可用 | `#f4f4f5` | `#27272a` |
| `--surface-neutral-hover` | 颜色 | — | 可用 | `#fafafa` | `#27272a` |
| `--surface-row-hover` | 颜色 | — | 可用 | `#f3f4f6` | `rgba(39, 39, 42, 0.5)` |
| `--surface-row-selected` | 颜色 | — | 可用 | `#f3f4f6` | `rgba(39, 39, 42, 0.6)` |
| `--surface-panel` | 颜色 | — | 可用 | `#ffffff` | `#18181b` |
| `--surface-canvas` | 颜色 | — | 可用 | `#f9fafb` | `#09090b` |
| `--surface-field` | 颜色 | — | 可用 | `#f9fafb` | `rgba(24, 24, 27, 0.6)` |
| `--surface-tint` | 颜色 | — | 可用 | `#f3f4f6` | `#27272a` |
| `--surface-tint-hover` | 颜色 | — | 可用 | `#e5e7eb` | `#3f3f46` |
| `--surface-table-stripe` | 颜色 | — | 可用 | `rgba(249, 250, 251, 0.5)` | `rgba(24, 24, 27, 0.4)` |
| `--user-message-bg` | 颜色 | — | 可用 | `var(--surface-active)` | `var(--surface-active)` |
| `--sidebar-floating-bg` | 颜色 | — | 可用 | `rgba(249, 248, 247, 0.68)` | `rgba(24, 24, 24, 0.68)` |
| `--sidebar-project-current-bg` | 颜色 | — | 可用 | `color-mix(in srgb, var(--fg) 3.5%, transparent)` | `rgba(255, 255, 255, 0.045)` |
| `--sidebar-project-current-ring` | 颜色 | — | 可用 | `color-mix(in srgb, var(--fg) 7%, transparent)` | `rgba(255, 255, 255, 0.07)` |
| `--sidebar-project-current-row-hover` | 颜色 | — | 可用 | `color-mix(in srgb, var(--fg) 4%, transparent)` | `rgba(255, 255, 255, 0.06)` |
| `--sidebar-thread-active-in-block-bg` | 颜色 | — | 可用 | `var(--surface)` | `var(--surface-active)` |
| `--titlebar-search-bg` | 颜色 | — | 可用 | `#e6e5e2` | `#3f3f3e` |
| `--overlay-scrim` | 颜色 | — | 可用 | `rgba(0, 0, 0, 0.55)` | `rgba(0, 0, 0, 0.55)` |
| `--scrim-soft` | 颜色 | — | 可用 | `rgba(0, 0, 0, 0.6)` | `rgba(0, 0, 0, 0.6)` |
| `--scrim-solid` | 颜色 | — | 可用 | `#000000` | 同浅色 |
| `--on-scrim` | 颜色 | — | 可用 | `#ffffff` | `#ffffff` |
| `--icon-plate` | 颜色 | — | 可用 | `#ffffff` | 同浅色 |
| `--switch-thumb` | 颜色 | — | 可用 | `#ffffff` | 同浅色 |

## 窗口与登录页背板（`backdrop`）

| 变量 | 类型 | 范围 | 登录页 | 浅色默认 | 深色默认 |
| --- | --- | --- | --- | --- | --- |
| `--system-backdrop-bg-light` | 颜色 | — | — | `rgba(249, 250, 251, 0.88)` | 同浅色 |
| `--system-backdrop-bg-dark` | 颜色 | — | — | `rgba(9, 9, 11, 0.88)` | 同浅色 |
| `--system-backdrop-bg-light-solid` | 颜色 | — | — | `#f9fafb` | 同浅色 |
| `--system-backdrop-bg-dark-solid` | 颜色 | — | — | `#09090b` | 同浅色 |
| `--system-backdrop-bg-light-clear` | 颜色 | — | — | `rgba(249, 250, 251, 0.5)` | 同浅色 |
| `--system-backdrop-bg-dark-clear` | 颜色 | — | — | `rgba(9, 9, 11, 0.55)` | 同浅色 |
| `--login-backdrop` | 颜色 | — | 可用 | `#f5f5f5` | `#030306` |

## 区块面板（`pane`）

| 变量 | 类型 | 范围 | 登录页 | 浅色默认 | 深色默认 |
| --- | --- | --- | --- | --- | --- |
| `--workspace-file-surface` | 颜色 | — | — | `#faf9f8` | `#1f1f1f` |
| `--workspace-conversation-surface` | 颜色 | — | — | `#fefefd` | `#131313` |
| `--workspace-editor-surface` | 颜色 | — | — | `#f6f5f4` | `#171717` |
| `--workspace-terminal-surface` | 颜色 | — | — | `#f0efed` | `#1b1b1b` |
| `--workspace-plugin-surface` | 颜色 | — | — | `#f8f7f6` | `#1d1d1d` |
| `--workspace-pane-contrast` | 颜色 | — | — | `#000000` | `#ffffff` |
| `--pane-border-color` | 颜色 | — | — | `var(--border-default)` | 同浅色 |
| `--pane-border-width` | 长度 | 0～2px | — | `1px` | 同浅色 |
| `--pane-shadow` | 阴影 | — | — | `0 0 #0000` | 同浅色 |
| `--pane-chrome-mix` | 百分比 | 50～100% | — | `96%` | 同浅色 |
| `--pane-tab-mix` | 百分比 | 50～100% | — | `93%` | 同浅色 |
| `--pane-hover-mix` | 百分比 | 50～100% | — | `89%` | 同浅色 |
| `--pane-header-height` | 长度 | 28～48px | — | `calc(2.75rem + 1px)` | 同浅色 |

## 描边（`border`）

| 变量 | 类型 | 范围 | 登录页 | 浅色默认 | 深色默认 |
| --- | --- | --- | --- | --- | --- |
| `--border-default` | 颜色 | — | 可用 | `#e6e7ea` | `rgba(63, 63, 70, 0.5)` |
| `--border-strong` | 颜色 | — | 可用 | `#d3d5da` | `#3f3f46` |
| `--line-hairline` | 颜色 | — | 可用 | `color-mix(in srgb, var(--fg) 8%, transparent)` | `color-mix(in srgb, var(--fg) 8%, transparent)` |
| `--border-subtle` | 颜色 | — | 可用 | `#e5e7eb` | `#27272a` |
| `--border-faint` | 颜色 | — | 可用 | `#f3f4f6` | `rgba(39, 39, 42, 0.5)` |
| `--border-field` | 颜色 | — | 可用 | `#e5e7eb` | `#3f3f46` |
| `--border-neutral` | 颜色 | — | 可用 | `#e4e4e7` | `#27272a` |
| `--border-neutral-hover` | 颜色 | — | 可用 | `#d4d4d8` | `#3f3f46` |

## 品牌（`brand`）

| 变量 | 类型 | 范围 | 登录页 | 浅色默认 | 深色默认 |
| --- | --- | --- | --- | --- | --- |
| `--brand-50` | 颜色 | — | 可用 | `#e6f4ff` | 同浅色 |
| `--brand-100` | 颜色 | — | 可用 | `#bae0ff` | 同浅色 |
| `--brand-200` | 颜色 | — | 可用 | `#91caff` | 同浅色 |
| `--brand-300` | 颜色 | — | 可用 | `#69b1ff` | 同浅色 |
| `--brand-400` | 颜色 | — | 可用 | `#4096ff` | 同浅色 |
| `--brand-500` | 颜色 | — | 可用 | `#1677ff` | 同浅色 |
| `--brand-600` | 颜色 | — | 可用 | `#0958d9` | 同浅色 |
| `--brand-700` | 颜色 | — | 可用 | `#003eb3` | 同浅色 |
| `--brand-800` | 颜色 | — | 可用 | `#002c8c` | 同浅色 |
| `--brand-900` | 颜色 | — | 可用 | `#001d66` | 同浅色 |
| `--brand-950` | 颜色 | — | 可用 | `#00123d` | 同浅色 |
| `--wna-primary` | 颜色 | — | 可用 | `var(--brand-500)` | `#3c89ff` |
| `--wna-primary-hover` | 颜色 | — | 可用 | `var(--brand-400)` | `#5da0ff` |
| `--wna-primary-active` | 颜色 | — | 可用 | `var(--brand-600)` | `#1f6fe5` |
| `--wna-primary-bg` | 颜色 | — | 可用 | `var(--brand-50)` | `rgba(60, 137, 255, 0.15)` |
| `--wna-primary-border` | 颜色 | — | 可用 | `var(--brand-200)` | `rgba(60, 137, 255, 0.35)` |
| `--on-accent` | 颜色 | — | 可用 | `#ffffff` | `#ffffff` |
| `--focus-ring` | 颜色 | — | 可用 | `var(--brand-500)` | `var(--brand-500)` |
| `--switch-on` | 颜色 | — | 可用 | `var(--brand-600)` | `var(--wna-primary)` |
| `--plugin-chip-border` | 颜色 | — | 可用 | `var(--brand-300)` | `var(--brand-700)` |
| `--plugin-chip-bg` | 颜色 | — | 可用 | `var(--brand-50)` | `color-mix(in srgb, var(--brand-950) 40%, transparent)` |
| `--plugin-chip-fg` | 颜色 | — | 可用 | `var(--brand-700)` | `var(--brand-300)` |
| `--plugin-chip-hover-bg` | 颜色 | — | 可用 | `var(--brand-100)` | `color-mix(in srgb, var(--brand-900) 40%, transparent)` |
| `--avatar-fallback-bg` | 颜色 | — | 可用 | `var(--brand-100)` | `color-mix(in srgb, var(--brand-500) 20%, transparent)` |

## 状态（`status`）

| 变量 | 类型 | 范围 | 登录页 | 浅色默认 | 深色默认 |
| --- | --- | --- | --- | --- | --- |
| `--success` | 颜色 | — | — | `#16a34a` | `#4ade80` |
| `--success-soft` | 颜色 | — | — | `#dcfce7` | `rgba(34, 197, 94, 0.15)` |
| `--success-border` | 颜色 | — | — | `#bbf7d0` | `rgba(34, 197, 94, 0.3)` |
| `--warning` | 颜色 | — | — | `#d97706` | `#fbbf24` |
| `--warning-soft` | 颜色 | — | — | `#fef3c7` | `rgba(245, 158, 11, 0.15)` |
| `--warning-border` | 颜色 | — | — | `#fde68a` | `rgba(245, 158, 11, 0.3)` |
| `--danger` | 颜色 | — | — | `#dc2626` | `#f87171` |
| `--danger-soft` | 颜色 | — | — | `#fee2e2` | `rgba(239, 68, 68, 0.15)` |
| `--danger-border` | 颜色 | — | — | `#fecaca` | `rgba(239, 68, 68, 0.3)` |
| `--info` | 颜色 | — | — | `#2563eb` | `#60a5fa` |
| `--info-soft` | 颜色 | — | — | `#dbeafe` | `rgba(59, 130, 246, 0.15)` |
| `--info-border` | 颜色 | — | — | `#bfdbfe` | `rgba(59, 130, 246, 0.3)` |
| `--on-warning` | 颜色 | — | — | `#1c1917` | `#1c1917` |
| `--on-danger` | 颜色 | — | — | `#ffffff` | `#450a0a` |
| `--badge-danger` | 颜色 | — | — | `#dc2626` | `#dc2626` |
| `--badge-warning` | 颜色 | — | — | `#b45309` | `#b45309` |
| `--badge-neutral` | 颜色 | — | — | `#71717a` | `#52525b` |
| `--on-badge` | 颜色 | — | — | `#ffffff` | `#ffffff` |
| `--state-running` | 颜色 | — | — | `#4f46e5` | `#6366f1` |

## 对话（`chat`）

| 变量 | 类型 | 范围 | 登录页 | 浅色默认 | 深色默认 |
| --- | --- | --- | --- | --- | --- |
| `--chat-block-bg` | 颜色 | — | — | `#f2f1ef` | `#1c1c1c` |
| `--chat-block-inset-bg` | 颜色 | — | — | `#fefefd` | `#262626` |
| `--chat-block-hover-bg` | 颜色 | — | — | `#ebeae7` | `#232323` |
| `--chat-row-hover-bg` | 颜色 | — | — | `var(--chat-block-bg)` | 同浅色 |
| `--chat-divider` | 颜色 | — | — | `rgba(0, 0, 0, 0.055)` | `rgba(255, 255, 255, 0.06)` |
| `--chat-terminal-bg` | 颜色 | — | — | `var(--chat-block-bg)` | 同浅色 |
| `--chat-composer-bg` | 颜色 | — | — | `var(--chat-block-bg)` | 同浅色 |
| `--chat-composer-focus-bg` | 颜色 | — | — | `var(--chat-block-hover-bg)` | 同浅色 |
| `--chat-field-bg` | 颜色 | — | — | `var(--chat-block-inset-bg)` | 同浅色 |
| `--chat-field-focus-bg` | 颜色 | — | — | `var(--surface)` | 同浅色 |
| `--chat-selected-bg` | 颜色 | — | — | `var(--wna-primary-bg)` | 同浅色 |
| `--chat-selected-fg` | 颜色 | — | — | `var(--wna-primary)` | 同浅色 |
| `--chat-link-badge-bg` | 颜色 | — | — | `#ffffff` | 同浅色 |
| `--chat-peer-fg` | 颜色 | — | — | `var(--success)` | 同浅色 |
| `--chat-peer-border` | 颜色 | — | — | `var(--success-border)` | 同浅色 |
| `--chat-status-run-fg` | 颜色 | — | — | `var(--wna-primary)` | 同浅色 |
| `--chat-status-run-bg` | 颜色 | — | — | `var(--wna-primary-bg)` | 同浅色 |
| `--chat-status-wait-fg` | 颜色 | — | — | `var(--wna-primary)` | 同浅色 |
| `--chat-status-wait-bg` | 颜色 | — | — | `var(--wna-primary-bg)` | 同浅色 |
| `--chat-status-ok-fg` | 颜色 | — | — | `var(--fg-secondary)` | 同浅色 |
| `--chat-status-ok-bg` | 颜色 | — | — | `var(--chat-block-inset-bg)` | 同浅色 |
| `--chat-status-bad-fg` | 颜色 | — | — | `var(--danger)` | 同浅色 |
| `--chat-status-bad-bg` | 颜色 | — | — | `var(--danger-soft)` | 同浅色 |
| `--chat-status-off-fg` | 颜色 | — | — | `var(--fg-subtle)` | 同浅色 |
| `--chat-status-off-bg` | 颜色 | — | — | `var(--chat-block-inset-bg)` | 同浅色 |
| `--message-row-selected-bg` | 颜色 | — | — | `#e5e7eb` | `#52525b` |
| `--question-nav-chip-bg` | 颜色 | — | — | `var(--surface-active)` | `#34343b` |
| `--question-nav-chip-fg` | 颜色 | — | — | `var(--fg-muted)` | `#b4b4bc` |
| `--assistant-message-bg` | 颜色 | — | — | `transparent` | 同浅色 |
| `--assistant-message-border` | 颜色 | — | — | `transparent` | 同浅色 |
| `--radius-assistant-message` | 长度 | 0～24px | — | `var(--radius-chat-block)` | 同浅色 |
| `--space-assistant-message-padding` | 长度 | 0～24px | — | `0px` | 同浅色 |
| `--assistant-message-blur` | 长度 | 0～24px | — | `0px` | 同浅色 |

## 任务（`task`）

| 变量 | 类型 | 范围 | 登录页 | 浅色默认 | 深色默认 |
| --- | --- | --- | --- | --- | --- |
| `--task-accent` | 颜色 | — | — | `#3b82f6` | 同浅色 |
| `--task-accent-hover` | 颜色 | — | — | `#2563eb` | 同浅色 |
| `--task-accent-focus` | 颜色 | — | — | `#60a5fa` | 同浅色 |

## 流程图（`flow`）

| 变量 | 类型 | 范围 | 登录页 | 浅色默认 | 深色默认 |
| --- | --- | --- | --- | --- | --- |
| `--flow-status-idle` | 颜色 | — | — | `#a1a1aa` | 同浅色 |
| `--flow-status-pending` | 颜色 | — | — | `var(--brand-300)` | 同浅色 |
| `--flow-status-running` | 颜色 | — | — | `#3b82f6` | 同浅色 |
| `--flow-status-running-ping` | 颜色 | — | — | `#60a5fa` | 同浅色 |
| `--flow-status-success` | 颜色 | — | — | `#10b981` | 同浅色 |
| `--flow-status-error` | 颜色 | — | — | `#ef4444` | 同浅色 |
| `--flow-status-skipped` | 颜色 | — | — | `#d4d4d8` | 同浅色 |
| `--flow-status-attention` | 颜色 | — | — | `#f59e0b` | 同浅色 |
| `--flow-node-selected` | 颜色 | — | — | `var(--flow-status-running)` | 同浅色 |

## 其他（`other`）

| 变量 | 类型 | 范围 | 登录页 | 浅色默认 | 深色默认 |
| --- | --- | --- | --- | --- | --- |
| `--cap-mcp-fg` | 颜色 | — | — | `#0f766e` | `#3fd6c2` |
| `--cap-mcp-soft` | 颜色 | — | — | `#e3f6f2` | `rgba(20, 184, 166, 0.14)` |
| `--cap-mcp-border` | 颜色 | — | — | `#9fded3` | `rgba(20, 184, 166, 0.34)` |
| `--syntax-fn` | 颜色 | — | — | `#795e26` | `#dcdcaa` |
| `--syntax-string` | 颜色 | — | — | `#a31515` | `#ce9178` |
| `--syntax-number` | 颜色 | — | — | `#098658` | `#b5cea8` |
| `--syntax-variable` | 颜色 | — | — | `#001080` | `#9cdcfe` |
| `--terminal-fg` | 颜色 | — | — | `#18181b` | `#d8d8de` |
| `--terminal-cursor` | 颜色 | — | — | `#18181b` | `#d8d8de` |
| `--terminal-selection` | 颜色 | — | — | `#dbeafe` | `#343946` |
| `--scrollbar-thumb` | 颜色 | — | — | `rgba(0, 0, 0, 0.15)` | `rgba(255, 255, 255, 0.15)` |
| `--scrollbar-thumb-hover` | 颜色 | — | — | `rgba(0, 0, 0, 0.25)` | `rgba(255, 255, 255, 0.25)` |
| `--scrollbar-thumb-active` | 颜色 | — | — | `rgba(0, 0, 0, 0.35)` | `rgba(255, 255, 255, 0.35)` |
| `--jump-highlight-bg` | 颜色 | — | — | `color-mix(in srgb, var(--wna-primary) 14%, var(--user-message-bg))` | `color-mix(in srgb, var(--wna-primary) 22%, var(--user-message-bg))` |
| `--find-match-bg` | 颜色 | — | — | `var(--wna-primary-border)` | `var(--wna-primary-border)` |
| `--find-current-bg` | 颜色 | — | — | `var(--wna-primary)` | `var(--wna-primary)` |
| `--find-current-fg` | 颜色 | — | — | `var(--on-accent)` | `#18181b` |
| `--orb-glow-cool` | 颜色 | — | — | `#5fd4ff` | `#5fd4ff` |
| `--orb-dot-ring` | 颜色 | — | — | `rgba(0, 0, 0, 0.35)` | `rgba(0, 0, 0, 0.35)` |
| `--titlebar-close-hover` | 颜色 | — | — | `#ef4444` | 同浅色 |

## 圆角（`radius`）

| 变量 | 类型 | 范围 | 登录页 | 浅色默认 | 深色默认 |
| --- | --- | --- | --- | --- | --- |
| `--radius-xs` | 长度 | 0～32px | 可用 | `0.125rem` | 同浅色 |
| `--radius-sm` | 长度 | 0～32px | 可用 | `0.125rem` | 同浅色 |
| `--radius-default` | 长度 | 0～32px | 可用 | `0.25rem` | 同浅色 |
| `--radius-md` | 长度 | 0～32px | 可用 | `0.375rem` | 同浅色 |
| `--radius-lg` | 长度 | 0～32px | 可用 | `0.5rem` | 同浅色 |
| `--radius-xl` | 长度 | 0～32px | 可用 | `0.75rem` | 同浅色 |
| `--radius-2xl` | 长度 | 0～32px | 可用 | `1rem` | 同浅色 |
| `--radius-3xl` | 长度 | 0～32px | 可用 | `1.5rem` | 同浅色 |
| `--radius-chat-block` | 长度 | 0～24px | 可用 | `8px` | 同浅色 |
| `--radius-chat-composer` | 长度 | 0～24px | — | `16px` | 同浅色 |
| `--radius-chat-control` | 长度 | 0～24px | 可用 | `4px` | 同浅色 |
| `--radius-chat-tag` | 长度 | 0～24px | 可用 | `3px` | 同浅色 |
| `--radius-chat-panel` | 长度 | 0～24px | 可用 | `6px` | 同浅色 |
| `--radius-pane` | 长度 | 0～24px | 可用 | `var(--radius-lg)` | 同浅色 |
| `--radius-modal` | 长度 | 0～28px | 可用 | `var(--radius-2xl)` | 同浅色 |
| `--radius-popover` | 长度 | 0～28px | 可用 | `var(--radius-xl)` | 同浅色 |
| `--radius-button` | 长度 | 0～28px | 可用 | `var(--radius-lg)` | 同浅色 |
| `--radius-bubble` | 长度 | 0～28px | 可用 | `var(--radius-lg)` | 同浅色 |

## 间距与密度（`spacing`）

| 变量 | 类型 | 范围 | 登录页 | 浅色默认 | 深色默认 |
| --- | --- | --- | --- | --- | --- |
| `--density` | 数值 | 0.75～1.25 | — | `1` | 同浅色 |
| `--space-pane-gap` | 长度 | 0～16px | — | `0.5rem` | 同浅色 |
| `--space-pane-header-padding` | 长度 | 4～16px | — | `0.5rem` | 同浅色 |
| `--space-composer-padding` | 长度 | 4～24px | — | `0.75rem` | 同浅色 |
| `--space-card-padding` | 长度 | 8～32px | — | `1.25rem` | 同浅色 |
| `--space-list-row` | 长度 | 4～20px | — | `0.75rem` | 同浅色 |

## 阴影（`shadow`）

| 变量 | 类型 | 范围 | 登录页 | 浅色默认 | 深色默认 |
| --- | --- | --- | --- | --- | --- |
| `--shadow-sm` | 阴影 | — | — | `0 1px 2px 0 rgb(0 0 0 / 0.05)` | 同浅色 |
| `--shadow-default` | 阴影 | — | — | `0 1px 3px 0 rgb(0 0 0 / 0.1), 0 1px 2px -1px rgb(0 0 0 / 0.1)` | 同浅色 |
| `--shadow-md` | 阴影 | — | — | `0 4px 6px -1px rgb(0 0 0 / 0.1), 0 2px 4px -2px rgb(0 0 0 / 0.1)` | 同浅色 |
| `--shadow-lg` | 阴影 | — | — | `0 10px 15px -3px rgb(0 0 0 / 0.1), 0 4px 6px -4px rgb(0 0 0 / 0.1)` | 同浅色 |
| `--shadow-xl` | 阴影 | — | — | `0 20px 25px -5px rgb(0 0 0 / 0.1), 0 8px 10px -6px rgb(0 0 0 / 0.1)` | 同浅色 |
| `--shadow-2xl` | 阴影 | — | — | `0 25px 50px -12px rgb(0 0 0 / 0.25)` | 同浅色 |
| `--shadow-float` | 阴影 | — | — | `0 2px 8px rgba(0, 0, 0, 0.1)` | `0 2px 8px rgba(0, 0, 0, 0.3)` |
| `--shadow-float-hover` | 阴影 | — | — | `0 2px 12px rgba(0, 0, 0, 0.15)` | `0 2px 12px rgba(0, 0, 0, 0.4)` |
| `--shadow-popover` | 阴影 | — | — | `0 6px 20px rgba(0, 0, 0, 0.1)` | `0 6px 20px rgba(0, 0, 0, 0.1)` |
| `--shadow-tooltip` | 阴影 | — | — | `0 4px 16px rgba(0, 0, 0, 0.12)` | `0 4px 16px rgba(0, 0, 0, 0.35)` |
| `--shadow-toolbar` | 阴影 | — | — | `0 1px 6px rgba(0, 0, 0, 0.22)` | `0 1px 6px rgba(0, 0, 0, 0.22)` |
| `--shadow-controls` | 阴影 | — | — | `0 0 2px 1px rgba(0, 0, 0, 0.08)` | `0 1px 4px rgba(0, 0, 0, 0.4)` |
| `--shadow-chat-pop` | 阴影 | — | — | `0 10px 30px rgba(0, 0, 0, 0.08), 0 1px 3px rgba(0, 0, 0, 0.05)` | `0 12px 32px rgba(0, 0, 0, 0.5), 0 0 0 1px rgba(255, 255, 255, 0.06)` |
| `--sidebar-thread-active-in-block-shadow` | 阴影 | — | — | `var(--shadow-controls)` | `0 0 0 1px rgba(255, 255, 255, 0.04)` |
| `--shadow-auth-card` | 阴影 | — | — | `0 25px 50px -12px rgb(0 0 0 / 0.4)` | 同浅色 |
| `--shadow-flow-attention` | 阴影 | — | — | `0 4px 6px -1px rgb(245 158 11 / 0.1), 0 2px 4px -2px rgb(245 158 11 / 0.1)` | 同浅色 |
| `--shadow-flow-error` | 阴影 | — | — | `0 4px 6px -1px rgb(239 68 68 / 0.1), 0 2px 4px -2px rgb(239 68 68 / 0.1)` | 同浅色 |
| `--shadow-flow-progress` | 阴影 | — | — | `0 0 8px rgba(59, 130, 246, 0.5)` | 同浅色 |

## 模糊与字距（`effect`）

| 变量 | 类型 | 范围 | 登录页 | 浅色默认 | 深色默认 |
| --- | --- | --- | --- | --- | --- |
| `--blur-overlay` | 长度 | 0～24px | — | `4px` | 同浅色 |
| `--tracking-kicker` | 长度 | 0～4px | — | `0.22em` | 同浅色 |
