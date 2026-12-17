/**
 * 模型配置页 v3 的样式（用户 12-09 定的规矩）：按钮只有主、次、危险、图标四种，高度一律 32；
 * 间距按 8 的倍数；字号三级（标题 16 用 text-subtitle，正文和标签 text-body，提示 text-caption）；
 * 少框少色，除警告外不用黄色，失败只占一行红字。颜色全部走语义 token，深浅主题自动切换。
 */
const BUTTON_SHAPE =
  "inline-flex h-8 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-lg px-4 text-body font-medium transition-colors disabled:cursor-not-allowed";
const BUTTON_BASE = `${BUTTON_SHAPE} disabled:opacity-40`;

/**
 * 主按钮：一个窗口只放一个（维护者 12-13 16:36）。点不了时是灰底灰字，不做成淡蓝。
 */
export const ME_BTN_PRIMARY = `${BUTTON_SHAPE} bg-brand text-on-accent enabled:hover:bg-brand-hover disabled:bg-chat-inset disabled:text-fg-subtle`;
/** 次按钮不描边，靠底色区分（用户 12-13：界面一律不用描边框）。 */
export const ME_BTN_SECONDARY = `${BUTTON_BASE} bg-chat-inset text-fg hover:bg-surface-hover`;
export const ME_BTN_DANGER = `${BUTTON_BASE} bg-danger-soft text-danger hover:opacity-80`;
export const ME_BTN_ICON =
  "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg disabled:cursor-not-allowed disabled:opacity-40";

/** 文字链接（重试、查看文档、去获取 Key）：次级灰字，悬停变正文色，不用蓝色（维护者 12-13 16:36）。 */
export const ME_LINK =
  "text-body text-fg-secondary transition-colors hover:text-fg disabled:cursor-not-allowed disabled:opacity-40";

/** 文字按钮：无底灰色小字（「管理服务商」、Key 行的停用 / 启用、取消）。 */
export const ME_TEXT_BTN =
  "inline-flex shrink-0 items-center whitespace-nowrap text-caption font-normal text-fg-secondary transition-colors hover:text-fg disabled:cursor-not-allowed disabled:opacity-40";
/** 删除第二次确认时的文字：只有这里用红色。 */
export const ME_TEXT_BTN_DANGER =
  "inline-flex shrink-0 items-center whitespace-nowrap text-caption font-normal text-danger transition-opacity hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-40";
/** 行内小图标按钮：灰色线条图标，悬停变正文色；必须带 title 和 aria-label。 */
export const ME_ICON_BTN_SM =
  "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg disabled:cursor-not-allowed disabled:opacity-40";

/** 详情窗里的一块（服务地址 / API Key / 模型）：块之间靠窗口正文的 24px 间距，块内 8px。 */
export const ME_BLOCK = "flex flex-col gap-2";
/** 块标题：13/600 次级灰；右边可放一个文字按钮。 */
export const ME_BLOCK_TITLE =
  "flex min-h-6 items-center justify-between gap-2 text-body font-semibold text-fg-secondary";

/** 32 高的单行输入框。 */
export const ME_INPUT =
  "h-8 w-full min-w-0 rounded-lg border border-line-strong bg-surface-elevated px-3 text-body text-fg outline-none transition-colors placeholder:text-fg-subtle focus:border-brand disabled:cursor-not-allowed disabled:opacity-50";

/** 输入框里右侧的小字（「本机」「回车添加」），叠在输入框上。 */
export const ME_INPUT_END =
  "pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-caption text-fg-subtle";

export const ME_MONO = "font-mono text-caption";

/** 模型列表限高、内部滚动：几百个模型（千问等）也不把上面的内容顶走（P-016）。 */
export const ME_LIST_SCROLL = "max-h-72 overflow-y-auto overscroll-contain";

export const ME_FIELD = "flex flex-col gap-2";
export const ME_LABEL = "flex items-center gap-2 text-body font-medium text-fg";
export const ME_HINT = "text-caption text-fg-subtle";
