/**
 * Tailwind 圆角、阴影、间距、补充颜色的变量化刻度（tailwind.config.ts 引用）。
 *
 * 值都读 index.css 的 CSS 变量，主题包只改变量就能换圆角、阴影和密度；变量缺失时退回
 * Tailwind 3 的默认值，视觉与改造前一致。白名单见 protocol/theme/user-theme-tokens.json。
 */

/** 透明度修饰符作用在 CSS 变量上。不带修饰符时 `<alpha-value>` 为 1，结果等于原色。 */
export function token(name: string): string {
  return `color-mix(in srgb, var(${name}) calc(<alpha-value> * 100%), transparent)`;
}

function cssVar(name: string, fallback: string): string {
  return `var(${name}, ${fallback})`;
}

/** 覆盖 Tailwind 预设圆角：数值档读 --radius-*，另加面板 / 弹窗 / 浮层 / 按钮 / 气泡五个语义档。 */
export const RADIUS_SCALE: Record<string, string> = {
  none: "0px",
  xs: cssVar("--radius-xs", "0.125rem"),
  sm: cssVar("--radius-sm", "0.125rem"),
  DEFAULT: cssVar("--radius-default", "0.25rem"),
  md: cssVar("--radius-md", "0.375rem"),
  lg: cssVar("--radius-lg", "0.5rem"),
  xl: cssVar("--radius-xl", "0.75rem"),
  "2xl": cssVar("--radius-2xl", "1rem"),
  "3xl": cssVar("--radius-3xl", "1.5rem"),
  full: "9999px",
  pane: cssVar("--radius-pane", "0.5rem"),
  modal: cssVar("--radius-modal", "1rem"),
  popover: cssVar("--radius-popover", "0.75rem"),
  button: cssVar("--radius-button", "0.5rem"),
  bubble: cssVar("--radius-bubble", "0.5rem"),
};

/**
 * 覆盖 Tailwind 预设阴影：数值档读 --shadow-*。
 * 值是变量后 `shadow-black/40` 这类阴影着色类不再生效，需要着色的地方用下面的具名档。
 */
export const SHADOW_SCALE: Record<string, string> = {
  sm: cssVar("--shadow-sm", "0 1px 2px 0 rgb(0 0 0 / 0.05)"),
  DEFAULT: cssVar(
    "--shadow-default",
    "0 1px 3px 0 rgb(0 0 0 / 0.1), 0 1px 2px -1px rgb(0 0 0 / 0.1)",
  ),
  md: cssVar("--shadow-md", "0 4px 6px -1px rgb(0 0 0 / 0.1), 0 2px 4px -2px rgb(0 0 0 / 0.1)"),
  lg: cssVar("--shadow-lg", "0 10px 15px -3px rgb(0 0 0 / 0.1), 0 4px 6px -4px rgb(0 0 0 / 0.1)"),
  xl: cssVar("--shadow-xl", "0 20px 25px -5px rgb(0 0 0 / 0.1), 0 8px 10px -6px rgb(0 0 0 / 0.1)"),
  "2xl": cssVar("--shadow-2xl", "0 25px 50px -12px rgb(0 0 0 / 0.25)"),
  inner: "inset 0 2px 4px 0 rgb(0 0 0 / 0.05)",
  none: "none",
  // 工作区面板外框阴影，默认无。
  pane: cssVar("--pane-shadow", "0 0 #0000"),
  // 登录 / 改密卡片：2xl 的几何、更深的黑影。
  "auth-card": cssVar("--shadow-auth-card", "0 25px 50px -12px rgb(0 0 0 / 0.4)"),
  // 任务流节点：待处理 / 配置问题 / 出错时的着色阴影，进度条的发光。
  "flow-attention": cssVar(
    "--shadow-flow-attention",
    "0 4px 6px -1px rgb(245 158 11 / 0.1), 0 2px 4px -2px rgb(245 158 11 / 0.1)",
  ),
  "flow-error": cssVar(
    "--shadow-flow-error",
    "0 4px 6px -1px rgb(239 68 68 / 0.1), 0 2px 4px -2px rgb(239 68 68 / 0.1)",
  ),
  "flow-progress": cssVar("--shadow-flow-progress", "0 0 8px rgba(59, 130, 246, 0.5)"),
};

const DENSITY_REF = "var(--density, 1)";
const NUMERIC_KEY_RE = /^\d+(?:\.\d+)?$/;
const REM_VALUE_RE = /^-?\d*\.?\d+rem$/;

/**
 * 间距刻度乘上 --density：只缩放数字档的 rem 值；px、0、侧栏对齐网格这类具名档原样保留。
 * `.density-fixed` 把 --density 钉回 1，给按像素对齐的区块（编辑器、终端、画布）用。
 */
export function densityScaled(scale: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(scale)) {
    out[key] =
      NUMERIC_KEY_RE.test(key) && REM_VALUE_RE.test(value)
        ? `calc(${value} * ${DENSITY_REF})`
        : value;
  }
  return out;
}

function densitySpace(name: string, fallback: string): string {
  return `calc(${cssVar(name, fallback)} * ${DENSITY_REF})`;
}

/** 语义内边距：px-pane-header / pr-pane-gap / p-composer / p-card / py-list-row，同样随密度缩放。 */
export const SEMANTIC_SPACING: Record<string, string> = {
  "pane-header": densitySpace("--space-pane-header-padding", "0.5rem"),
  "pane-gap": densitySpace("--space-pane-gap", "0.5rem"),
  composer: densitySpace("--space-composer-padding", "0.75rem"),
  card: densitySpace("--space-card-padding", "1.25rem"),
  "list-row": densitySpace("--space-list-row", "0.75rem"),
};

/** P2 补齐的颜色名：值在 index.css，明暗各一套。 */
export const EXTRA_COLORS = {
  // 中性锌灰底（原 zinc-50 / zinc-100 / zinc-800 组合）。
  "surface-neutral": {
    DEFAULT: token("--surface-neutral"),
    muted: token("--surface-neutral-muted"),
    hover: token("--surface-neutral-hover"),
  },
  // 列表行悬停 / 选中（原 gray-100 与 zinc-800 半透明）。
  "surface-row": {
    hover: token("--surface-row-hover"),
    selected: token("--surface-row-selected"),
  },
  "surface-panel": token("--surface-panel"),
  "surface-canvas": token("--surface-canvas"),
  "surface-field": token("--surface-field"),
  "surface-tint": {
    DEFAULT: token("--surface-tint"),
    hover: token("--surface-tint-hover"),
  },
  "surface-table-stripe": token("--surface-table-stripe"),
  // 深浅皮肤都是白底的小块：图标底板、开关滑块。
  "icon-plate": token("--icon-plate"),
  "switch-thumb": token("--switch-thumb"),
  "scrim-solid": token("--scrim-solid"),
  // 截图隐私遮挡：固定纯黑，不进主题白名单。
  "privacy-mask": token("--privacy-mask"),
  "titlebar-close-hover": token("--titlebar-close-hover"),
  "line-subtle": token("--border-subtle"),
  "line-faint": token("--border-faint"),
  "line-field": token("--border-field"),
  "line-neutral": {
    DEFAULT: token("--border-neutral"),
    hover: token("--border-neutral-hover"),
  },
  "pane-border": token("--pane-border-color"),
  "plugin-chip": {
    border: token("--plugin-chip-border"),
    bg: token("--plugin-chip-bg"),
    fg: token("--plugin-chip-fg"),
    hover: token("--plugin-chip-hover-bg"),
  },
  "avatar-fallback": token("--avatar-fallback-bg"),
  // 任务编排的蓝色强调（用户 11-28 定：与 brand 分开）。
  "task-accent": {
    DEFAULT: token("--task-accent"),
    hover: token("--task-accent-hover"),
    focus: token("--task-accent-focus"),
  },
  "flow-status": {
    idle: token("--flow-status-idle"),
    pending: token("--flow-status-pending"),
    running: token("--flow-status-running"),
    "running-ping": token("--flow-status-running-ping"),
    success: token("--flow-status-success"),
    error: token("--flow-status-error"),
    skipped: token("--flow-status-skipped"),
    attention: token("--flow-status-attention"),
  },
  "flow-node-selected": token("--flow-node-selected"),
} as const;
