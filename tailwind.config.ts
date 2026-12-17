import type { Config } from "tailwindcss";
import { TAILWIND_PLUGINS } from "./src/shared/theme/tailwindPlugins";
import {
  MONO_FONT_STACK,
  TYPE_SCALE_LEADING_PX,
  TYPE_SCALE_VAR,
  type TypeScaleTier,
} from "./src/stores/typeScale";
import { FONT_SANS_VAR_REF } from "./src/shared/theme/harmonyFont";
import { MODAL_ABOVE_POPOVER_Z_INDEX } from "./src/shared/ui/modalConstants";
import { SIDEBAR_ROW_SPACING } from "./src/components/Layout/workspaceSidebar/rowGeometry";
import {
  EXTRA_COLORS,
  RADIUS_SCALE,
  SEMANTIC_SPACING,
  SHADOW_SCALE,
  densityScaled,
  token,
} from "./src/shared/theme/tailwindScales";

type ThemeFn = (path: string) => unknown;

/** 解析后的 spacing（含 extend 里的侧栏网格），乘上 --density。 */
function scaledSpacing(theme: ThemeFn): Record<string, string> {
  return densityScaled(theme("spacing") as Record<string, string>);
}

/** 字号与行高都读 ThemeBridge 写在 <html> 上的整数像素变量。 */
function fontTier(tier: TypeScaleTier): [string, { lineHeight: string }] {
  const size = `var(${TYPE_SCALE_VAR[tier]})`;
  return [size, { lineHeight: `calc(${size} + ${TYPE_SCALE_LEADING_PX[tier]}px)` }];
}

export default {
  darkMode: "class",
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    // 圆角、阴影、内外边距、间隙读 CSS 变量（src/shared/theme/tailwindScales.ts），主题包可覆盖。
    borderRadius: RADIUS_SCALE,
    boxShadow: SHADOW_SCALE,
    padding: ({ theme }) => ({ ...scaledSpacing(theme), ...SEMANTIC_SPACING }),
    margin: ({ theme }) => ({ auto: "auto", ...scaledSpacing(theme) }),
    gap: ({ theme }) => scaledSpacing(theme),
    space: ({ theme }) => scaledSpacing(theme),
    extend: {
      fontFamily: {
        // 与全局字体族同源：`--font-sans` 按界面语言取字体栈（src/shared/theme/harmonyFont.ts）。
        sans: [FONT_SANS_VAR_REF],
        mono: MONO_FONT_STACK,
      },
      // 语义字号档（UI chrome）：每档显示设置对应一组整数像素（src/stores/typeScale.ts），
      // 随设置缩放且不出现小数字号。详见 docs/前端字体与颜色规范.md。
      fontSize: {
        micro: fontTier("micro"),
        caption: fontTier("caption"),
        body: fontTier("body"),
        "body-lg": fontTier("body-lg"),
        subtitle: fontTier("subtitle"),
        title: fontTier("title"),
      },
      // 侧栏对话行对齐网格（图标格、标题缩进、fork 子分组竖线与子行缩进），推导见 rowGeometry.ts。
      spacing: SIDEBAR_ROW_SPACING,
      // 小号标签（kicker）字距：值在 index.css 的 --tracking-kicker，中文界面为 normal。
      letterSpacing: {
        kicker: "var(--tracking-kicker)",
      },
      // 对话消息列与输入框的最大宽度：随宽屏档位变化（index.css 的 --chat-column-max）。
      maxWidth: {
        chat: "var(--chat-column-max)",
      },
      // 弹窗三档尺寸（AppModal compact / form / workspace），标题栏面板（消息、待办）沿用 form 宽。
      width: {
        "modal-sm": "400px",
        "modal-form": "560px",
        "modal-lg": "900px",
      },
      // 与 width 的 modal-lg 成对：workspace 档弹窗高度。
      height: {
        "modal-lg": "640px",
        // 停靠条按钮（dock-chips/constants.ts 的 DOCK_BUTTON）：放在 30px 胶囊或表头里上下各留 4px。
        "dock-button": "22px",
        // 用户长气泡折叠时的底部渐隐：正好一整行（lh = 所在元素的行高），只压暗最后一行。
        "user-bubble-fade": "1lh",
      },
      // 与 height 的 dock-button 成对：停靠条图标按钮的方形边长。
      size: {
        "dock-button": "22px",
      },
      maxHeight: {
        // 用户长气泡折叠高度：整数行（lh），不论 leading 多少都按整行截断，不切半行。
        "user-bubble-clamp": "4lh",
        // workspace 档弹窗改成高度随内容时的封顶：不超过 height 的 modal-lg，也不超过遮罩可用高度。
        "modal-lg": "min(640px, 100%)",
      },
      // 能力卡片与「添加」虚线卡的最小高度（catalogCardStyles.ts），固定像素不随字号档缩放。
      minHeight: {
        "catalog-card": "150px",
        // 工作区面板标题栏高度，值在 index.css 的 --pane-header-height。
        "pane-header": "var(--pane-header-height, calc(2.75rem + 1px))",
      },
      // 遮罩毛玻璃半径，低画质模式（lowGraphics.css）压成 0。
      backdropBlur: {
        overlay: "var(--blur-overlay, 4px)",
      },
      borderWidth: {
        pane: "var(--pane-border-width, 1px)",
      },
      zIndex: {
        modal: "100",
        // 浮层（消息、待办等）里打开的弹窗，盖住浮层本身；值见 modalConstants。
        "modal-raised": String(MODAL_ABOVE_POPOVER_Z_INDEX),
      },
      colors: {
        // 色值在 index.css 的 --brand-* / --wna-primary*。这里只暴露名字。
        brand: {
          50: token("--brand-50"),
          100: token("--brand-100"),
          200: token("--brand-200"),
          300: token("--brand-300"),
          400: token("--brand-400"),
          500: token("--brand-500"),
          600: token("--brand-600"),
          700: token("--brand-700"),
          800: token("--brand-800"),
          900: token("--brand-900"),
          950: token("--brand-950"),
          DEFAULT: token("--wna-primary"),
          hover: token("--wna-primary-hover"),
          active: token("--wna-primary-active"),
          soft: token("--wna-primary-bg"),
          border: token("--wna-primary-border"),
        },
        "on-accent": token("--on-accent"),
        // 实色 warning / danger 底上的文字（角标等），明暗各自保证对比度 ≥ 4.5:1。
        "on-warning": token("--on-warning"),
        "on-danger": token("--on-danger"),
        // 计数角标（UnreadBadge）：三档实色底 + 白字，明暗各自 ≥ 4.5:1。
        badge: {
          danger: token("--badge-danger"),
          warning: token("--badge-warning"),
          neutral: token("--badge-neutral"),
        },
        "on-badge": token("--on-badge"),
        // 开关开启态轨道（0092）：浅色 brand-600，深色同 --wna-primary。
        "switch-on": token("--switch-on"),
        // 语义文本中性色（明暗由 index.css 的 CSS 变量切换，无需手写 dark:）。
        fg: {
          DEFAULT: token("--fg"),
          secondary: token("--fg-secondary"),
          muted: token("--fg-muted"),
          subtle: token("--fg-subtle"),
          "history-inactive": token("--fg-conversation-history-inactive"),
        },
        sidebar: {
          DEFAULT: token("--sidebar-fg"),
          hover: token("--sidebar-fg-hover"),
          active: token("--sidebar-fg-active"),
        },
        // 当前项目整块高亮：bg-sidebar-current / ring-sidebar-current-ring / 块内行悬停与当前对话底。
        "sidebar-current": {
          DEFAULT: token("--sidebar-project-current-bg"),
          ring: token("--sidebar-project-current-ring"),
          "row-hover": token("--sidebar-project-current-row-hover"),
          thread: token("--sidebar-thread-active-in-block-bg"),
        },
        // 语义状态色：text / bg / border 复用同一变量族。
        success: {
          DEFAULT: token("--success"),
          soft: token("--success-soft"),
          border: token("--success-border"),
        },
        warning: {
          DEFAULT: token("--warning"),
          soft: token("--warning-soft"),
          border: token("--warning-border"),
        },
        danger: {
          DEFAULT: token("--danger"),
          soft: token("--danger-soft"),
          border: token("--danger-border"),
        },
        info: {
          DEFAULT: token("--info"),
          soft: token("--info-soft"),
          border: token("--info-border"),
        },
        // 「/」能力引用的 MCP 包裹（方案 A 青色）：text-cap-mcp / bg-cap-mcp-soft / border-cap-mcp-border。
        "cap-mcp": {
          DEFAULT: token("--cap-mcp-fg"),
          soft: token("--cap-mcp-soft"),
          border: token("--cap-mcp-border"),
        },
        // 语义表面色：背景 / 悬停 / 选中 / 浮层，明暗由 index.css 的 CSS 变量切换，
        // 组件无需手写 dark: 配对。
        surface: {
          DEFAULT: token("--surface"),
          elevated: token("--surface-elevated"),
          hover: token("--surface-hover"),
          active: token("--surface-active"),
          overlay: token("--surface-overlay"),
          // 卡片内的图标块与次按钮：深色比 active 高一档（能力卡、远端卡共用）。
          "card-control": token("--surface-card-control"),
          // 浮层上的卡片底与悬停（标题栏「定时」面板）：深色比浮层亮一档。
          "overlay-card": token("--surface-overlay-card"),
          "overlay-card-hover": token("--surface-overlay-card-hover"),
          // 浮层卡片里的按钮底与悬停：深色比卡片再亮一档，不凹成黑洞。
          "overlay-card-control": token("--surface-overlay-card-control"),
          "overlay-card-control-hover": token("--surface-overlay-card-control-hover"),
        },
        // 应用窗口框背景。
        app: token("--surface-app"),
        // 用户消息气泡：工作区内从 pane 层级色派生，避免与正文底色融为一体。
        "user-message": token("--user-message-bg"),
        // 窄屏悬浮侧边栏：半透明实体色叠加 backdrop blur。
        "sidebar-floating": token("--sidebar-floating-bg"),
        // 系统级 Acrylic/Mica 上方的半透明调色层。
        "system-backdrop": token("--system-backdrop-bg"),
        scrim: token("--overlay-scrim"),
        // 图片角标、悬浮工具条这类较浅的压暗底。
        "scrim-soft": token("--scrim-soft"),
        // 叠在遮罩、图片、灯箱上的文字。
        "on-scrim": token("--on-scrim"),
        // HTML 预览 iframe 的纸面，深浅皮肤都是白底。
        "preview-paper": token("--preview-paper"),
        // 纸面上的墨色（二维码码点等），深浅皮肤都是纯黑。
        "preview-ink": token("--preview-ink"),
        // 文档纸面（Excel 表格区）：白纸深字，深浅皮肤都不反转；表头与工具栏仍用 surface / fg。
        "doc-paper": {
          DEFAULT: token("--doc-paper-bg"),
          ink: token("--doc-paper-ink"),
          gridline: token("--doc-paper-gridline"),
          hover: token("--doc-paper-hover"),
        },
        // 计划 / 续跑这类“运行中”独立状态，与 brand 区分。
        "state-running": token("--state-running"),
        // 命令高亮色（VS Code Light+ / Dark+），值在 index.css 的 --syntax-*。
        syntax: {
          fn: token("--syntax-fn"),
          string: token("--syntax-string"),
          number: token("--syntax-number"),
          variable: token("--syntax-variable"),
        },
        "login-backdrop": token("--login-backdrop"),
        // 焦点环：ring-focus / border-focus。
        focus: token("--focus-ring"),
        // 对话界面（雾）：雾块 / 嵌套 / 悬停 / 分隔 / 终端 / 输入框 / 选中。值在 index.css 的 --chat-*。
        chat: {
          block: token("--chat-block-bg"),
          inset: token("--chat-block-inset-bg"),
          hover: token("--chat-block-hover-bg"),
          "row-hover": token("--chat-row-hover-bg"),
          divider: token("--chat-divider"),
          terminal: token("--chat-terminal-bg"),
          composer: token("--chat-composer-bg"),
          "composer-focus": token("--chat-composer-focus-bg"),
          field: token("--chat-field-bg"),
          "field-focus": token("--chat-field-focus-bg"),
          selected: token("--chat-selected-bg"),
          "selected-fg": token("--chat-selected-fg"),
          // 对话区底色：停靠胶囊叠压时描边用（ring-chat-surface），叠在一起也分得清边。
          surface: token("--workspace-conversation-surface"),
          // 消息浮窗选中行的中性灰底：bg-chat-message-row-selected（Q350）。
          "message-row-selected": token("--message-row-selected-bg"),
          "link-badge": token("--chat-link-badge-bg"),
          peer: token("--chat-peer-fg"),
          "peer-border": token("--chat-peer-border"),
        },
        // 对话状态标签：text-chat-status-run / bg-chat-status-run-soft …
        "chat-status": {
          run: { DEFAULT: token("--chat-status-run-fg"), soft: token("--chat-status-run-bg") },
          wait: { DEFAULT: token("--chat-status-wait-fg"), soft: token("--chat-status-wait-bg") },
          ok: { DEFAULT: token("--chat-status-ok-fg"), soft: token("--chat-status-ok-bg") },
          bad: { DEFAULT: token("--chat-status-bad-fg"), soft: token("--chat-status-bad-bg") },
          off: { DEFAULT: token("--chat-status-off-fg"), soft: token("--chat-status-off-bg") },
        },
        // 语义中性边框：默认 / 强调。
        line: {
          DEFAULT: token("--border-default"),
          strong: token("--border-strong"),
          // primary 文字色 8% 的细线：卡片外框、开关轨道描边。
          hairline: token("--line-hairline"),
        },
        ...EXTRA_COLORS,
      },
      // 让无颜色的裸 `.border` 跟随语义边框 token（明暗自适应），取代 Tailwind
      // 预设的固定 gray-200——后者在暗色下接近全白、在浅色下偏硬不协调。
      borderColor: {
        DEFAULT: token("--border-default"),
      },
      // 对话界面圆角，值在 index.css 的 --radius-chat-*，主题可覆盖。
      borderRadius: {
        "chat-block": "var(--radius-chat-block)",
        "chat-composer": "var(--radius-chat-composer)",
        "chat-control": "var(--radius-chat-control)",
        "chat-tag": "var(--radius-chat-tag)",
        "chat-panel": "var(--radius-chat-panel)",
      },
      // 对话下拉面板的浮层阴影，值在 index.css 的 --shadow-chat-pop，明暗各一套。
      boxShadow: {
        "chat-pop": "var(--shadow-chat-pop)",
        // 轻提示（停靠胶囊的 tooltip），值在 index.css 的 --shadow-tooltip。
        tooltip: "var(--shadow-tooltip)",
        // 当前项目块里的当前对话（浅色白卡片浮起）。
        "sidebar-current-thread": "var(--sidebar-thread-active-in-block-shadow)",
      },
      // 可撤销轻提示底部的倒计时细条（shared/ui/UndoToast），时长由组件用 animationDuration 覆盖。
      keyframes: {
        "undo-toast-drain": {
          from: { transform: "scaleX(1)" },
          to: { transform: "scaleX(0)" },
        },
      },
      animation: {
        "undo-toast-drain": "undo-toast-drain 5s linear forwards",
      },
    },
  },
  // `@tailwindcss/container-queries`：编辑区支持任意分栏拆分，`sm:`/`lg:` 这类
  // 视口断点在窄分栏场景下完全失真（分栏被挤到 200px 宽时，视口仍可能是宽屏，
  // 断点照样按宽屏渲染多列，把卡片挤爆）。给需要"随自身实际宽度换行数"的区块
  // （如编辑工作区主页）套 `@container` 后改用 `@sm:`/`@lg:` 等容器断点前缀，
  // 断点判据变成该容器自身渲染宽度，不再依赖窗口整体尺寸。
  plugins: TAILWIND_PLUGINS,
} satisfies Config;
