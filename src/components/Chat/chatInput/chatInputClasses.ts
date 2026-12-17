/** 文件 / 引用芯片里名字的截断宽度，所有芯片统一一档；用 rem 以跟随全局字号缩放。 */
export const CHIP_LABEL_MAX_WIDTH_CLASS = "max-w-[8.75rem]";

/**
 * 编辑区行高。chip 高度（{@link CHIP_BASE_CLASS}）必须小于它，chip 才不会撑高所在行。
 * 主输入、气泡编辑、排队编辑共用。
 */
export const COMPOSER_LINE_HEIGHT = 1.6;

/** 输入框空着时的行数：固定两行半。 */
export const COMPOSER_MIN_LINES = 2.5;

/**
 * 输入框空着时的最小高度 = {@link COMPOSER_MIN_LINES} × 行高（{@link COMPOSER_LINE_HEIGHT}
 * 个 em）。内容多时照旧自动长高，上限由挂载处给。
 * 聊天输入框（普通与悬浮同一个组件）与使用引导里的演示输入框共用。
 * 用户主题给了 `layout.composerMinHeight` 时改用主题的高度（`--theme-composer-min-height`，
 * 只在主题生效期间存在，见 `features/theme/runtime/themeLayoutVars`）。
 * tailwind 只认字面量 class，单测校验它与两个常量一致。
 */
export const COMPOSER_INPUT_MIN_HEIGHT_CLASS =
  "min-h-[var(--theme-composer-min-height,calc(2.5*1.6em))]";

/**
 * 编辑区骨架。用 `break-words`（overflow-wrap: break-word）而非 `break-all`：后者会把英文
 * 单词、路径在任意字母处拆开，chip 前后的词被拆到两行，看上去像 chip 错位。
 */
/**
 * Tab 缩进的显示宽度。浏览器默认 8 列；输入框、已发送气泡、编辑态必须同一档，
 * 否则同一条消息在不同位置缩进宽窄不一。
 */
export const COMPOSER_TAB_SIZE_CLASS = "[tab-size:4]";

export const COMPOSER_EDITABLE_CLASS = `w-full min-w-0 bg-transparent text-subtitle text-fg focus:outline-none overflow-y-auto whitespace-pre-wrap break-words ${COMPOSER_TAB_SIZE_CLASS}`;

/**
 * 所有 chip 的统一骨架（输入框命令式 DOM、气泡 React、排队预览共用）。
 *
 * 固定高度 + `align-middle`：inline-flex 的基线取第一个子元素，带缩略图时会落在图片底边，
 * 用 baseline 对齐会把整行顶高（错行）；固定高度且小于行高后行距恒定。
 */
export const CHIP_BASE_CLASS =
  "inline-flex h-[1.5em] max-w-full items-center gap-1 px-1.5 mx-px rounded-md border text-caption font-medium leading-none align-middle whitespace-nowrap";
/** chip 的名称段。 */
export const CHIP_LABEL_CLASS = `truncate ${CHIP_LABEL_MAX_WIDTH_CLASS}`;
/** chip 的附加信息段（行号 / 页码）。 */
export const CHIP_META_CLASS = "shrink-0 opacity-70 text-micro";
/** chip 的关闭 ×。 */
export const CHIP_CLOSE_CLASS = "inline-flex cursor-pointer opacity-60 hover:opacity-100 ml-0.5";
/** chip 内的缩略图：与图标同一档尺寸，不撑高 chip。 */
export const CHIP_THUMB_CLASS = "h-[1.25em] w-[1.25em] shrink-0 rounded-sm object-cover";
/**
 * 图片 chip：只显示缩略图，不带文件名、内边距和边框。高度同 {@link CHIP_BASE_CLASS}，
 * 小于行高，不撑高所在行；`relative` 供右上角的删除角标定位。
 */
const CHIP_MEDIA_SHELL_CLASS =
  "relative inline-flex h-[1.5em] w-[1.5em] mx-px shrink-0 align-middle";
export const CHIP_IMAGE_CLASS = `${CHIP_MEDIA_SHELL_CLASS} rounded-md`;
/** 插件圆球：与图片 chip 同一骨架，只把圆角换成整圆；不带文字和边框。 */
export const CHIP_PLUGIN_ORB_CLASS = `${CHIP_MEDIA_SHELL_CLASS} rounded-full`;
/** 图片 chip 内的缩略图，铺满 chip。 */
export const CHIP_IMAGE_THUMB_CLASS = "h-full w-full rounded-md object-cover";
/** 图片 chip 右上角的删除角标。 */
export const CHIP_IMAGE_CLOSE_CLASS =
  "absolute -right-1 -top-1 inline-flex size-3 cursor-pointer items-center justify-center rounded-full border border-line bg-surface-elevated text-micro leading-none text-fg-secondary shadow-sm hover:text-fg";
/** 输入框里的 chip：整块选中、可按住拖动换位置。 */
export const CHIP_EDITABLE_CLASS = "select-all cursor-grab";
/** 技能 chip（`#name`）。 */
export const CHIP_SKILL_CLASS = `${CHIP_BASE_CLASS} bg-brand-soft text-brand border-brand-border`;
/** 提及 chip（`@name`）。 */
export const CHIP_MENTION_CLASS = `${CHIP_BASE_CLASS} bg-info-soft text-info border-info-border`;
/** 片段引用 chip：中性灰，语义 token 自带明暗。 */
export const CHIP_NEUTRAL_CLASS = `${CHIP_BASE_CLASS} border-line bg-surface-active text-fg-secondary transition-colors hover:border-line-strong hover:text-fg`;
/** MCP 服务 / 工具 chip：方案 A 的青色语义 token。 */
export const CHIP_MCP_CLASS = `${CHIP_BASE_CLASS} border-cap-mcp-border bg-cap-mcp-soft text-cap-mcp`;
/** CLI chip：中性灰（不另加 token），名字用等宽字。 */
export const CHIP_CLI_CLASS = CHIP_NEUTRAL_CLASS;
/** 不可用的 MCP / CLI chip：去底色、虚线框、浅灰字，尾部另挂状态小图标。 */
export const CHIP_OFF_CLASS = `${CHIP_BASE_CLASS} border-dashed border-line-strong bg-transparent text-fg-subtle`;
