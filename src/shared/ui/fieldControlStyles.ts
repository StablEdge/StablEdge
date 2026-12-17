/**
 * 表单「字段型」控件触发器（设置页下拉、模型 Cascader field 变体等）。
 * 明暗色由 index.css 的 --surface-* / --border-* / --fg 变量随 .dark 切换，勿写 dark: 配对。
 */
const FIELD_CONTROL_TRIGGER_BASE = [
  "flex min-w-0 items-center gap-2",
  "rounded-lg border border-line-strong bg-surface-elevated",
  "px-3 py-1.5 text-body font-medium text-fg shadow-sm",
  "transition-colors duration-300 hover:bg-surface-hover",
  "disabled:cursor-not-allowed disabled:opacity-50",
].join(" ");

/** 撑满外层固定宽度槽位的变体（设置页 `SettingsControlSlot` 等）。 */
export const FIELD_CONTROL_TRIGGER_CLASS = `${FIELD_CONTROL_TRIGGER_BASE} w-full`;

/**
 * 按内容宽度且不参与收缩的变体，用于直接摆在自定义 flex 行里的场景。
 *
 * 不能在这种行里用 `w-full` 变体：它会把 flex 基准尺寸算成整行宽度，同行的说明
 * 文字被压到 0 宽后逐字换行，看起来像竖排。
 */
export const FIELD_CONTROL_TRIGGER_AUTO_WIDTH_CLASS = `${FIELD_CONTROL_TRIGGER_BASE} shrink-0`;

/** 紧凑单行输入框（对话查找条、文件搜索视图等工具条内的文本框）。 */
export const FIELD_INPUT_CLASS = [
  "min-w-0 flex-1 rounded-md border border-line bg-surface",
  "px-2 py-1 text-caption text-fg",
  "outline-none focus:border-brand-400",
].join(" ");

/** 标准纵向表单文本框；业务组件只追加尺寸、字体或校验态差异。 */
export const FIELD_TEXT_INPUT_CLASS = [
  "w-full rounded-md border border-line bg-surface-elevated",
  "px-2.5 py-2 text-body text-fg",
  "outline-none transition-colors placeholder:text-fg-subtle focus:border-brand-400",
  "disabled:cursor-not-allowed disabled:opacity-50",
].join(" ");

/** 信息密集区域使用的紧凑纵向表单文本框。 */
export const FIELD_COMPACT_INPUT_CLASS = [
  "w-full rounded-md border border-line bg-surface-elevated",
  "px-2.5 py-1.5 text-caption text-fg",
  "outline-none transition-colors placeholder:text-fg-subtle focus:border-brand-400",
  "disabled:cursor-not-allowed disabled:opacity-50",
].join(" ");

/** 标准原生下拉框，与纵向表单文本框共享视觉口径。 */
export const FIELD_SELECT_CLASS = [
  "min-w-0 flex-1 rounded-md border border-line bg-surface-elevated",
  "px-2.5 py-2 text-body text-fg",
  "outline-none transition-colors focus:border-brand-400",
  "disabled:cursor-not-allowed disabled:opacity-50",
].join(" ");

/**
 * 带内嵌动作图标的输入框外壳：描边 / 填色 / 聚焦态由外壳承担，图标贴在框内右侧。
 *
 * 用于选项开关数量较多的窄工具条——把开关排在输入框外会额外吃掉一整行，
 * 且行内只有几个图标时视觉上很空。
 */
export const FIELD_SHELL_CLASS = [
  "flex min-w-0 flex-1 items-center gap-0.5",
  "rounded-md border border-line bg-surface pr-1",
  "transition-colors focus-within:border-brand-400",
].join(" ");

/** `FIELD_SHELL_CLASS` 内的裸输入框：自身不描边不填色。 */
export const FIELD_BARE_INPUT_CLASS =
  "min-w-0 flex-1 bg-transparent px-2 py-1 text-caption text-fg outline-none";

/** 工具条内的小号方形幽灵图标按钮（上一个 / 下一个 / 关闭等无状态动作）。 */
export const ICON_BUTTON_CLASS =
  "rounded p-1 text-fg-muted transition-colors hover:bg-surface-hover disabled:opacity-40";

/**
 * 可切换的小号图标按钮（区分大小写 / 正则等选项开关）。
 *
 * 选中态用品牌色淡染而非填充，避免在密集工具条里抢过输入框的视觉重心。
 */
export function iconToggleClass(active: boolean): string {
  return `rounded p-1 transition-colors ${
    active ? "bg-brand-500/15 text-brand-600" : "text-fg-muted hover:bg-surface-hover"
  }`;
}
