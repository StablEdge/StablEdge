/**
 * 对话区排版设置：最大宽度、字体类型。
 *
 * 设置 › 通用 和顶部栏布局下拉里的「对话布局」分区读写同一份值（`useThemeStore`，存在
 * `theme-storage` 里）。字体只作用在对话视图，不改全局（见 `features/chat/wide-column`）；
 * 字号就是全局字号（themeStore.fontSize），分区里的拖动条直接改它。
 */

/**
 * 对话区宽度：自动在标准和宽之间按对话栏宽度切换；标准、宽两档有上限，铺满不设上限
 * （对话区宽度减去两侧留白）。自动档不会选到铺满。
 */
export const CHAT_COLUMN_WIDTH_AUTO = "auto";
export const CHAT_COLUMN_WIDTH_STANDARD = "standard";
export const CHAT_COLUMN_WIDTH_WIDE = "wide";
export const CHAT_COLUMN_WIDTH_FILL = "fill";
/** 自定义：列宽取用户拖动对话区两侧手柄或在设置里填的像素值，仍不超过对话栏可用宽度。 */
export const CHAT_COLUMN_WIDTH_CUSTOM = "custom";

/** 固定档，从窄到宽。 */
export const CHAT_COLUMN_WIDTHS = [
  CHAT_COLUMN_WIDTH_STANDARD,
  CHAT_COLUMN_WIDTH_WIDE,
  CHAT_COLUMN_WIDTH_FILL,
] as const;
/** 生效的宽度档：固定档或自定义（自定义的列宽另存在 `chatColumnCustomWidthPx`）。 */
export type ChatColumnWidth = (typeof CHAT_COLUMN_WIDTHS)[number] | typeof CHAT_COLUMN_WIDTH_CUSTOM;

export const CHAT_COLUMN_WIDTH_MODES = [
  CHAT_COLUMN_WIDTH_AUTO,
  ...CHAT_COLUMN_WIDTHS,
  CHAT_COLUMN_WIDTH_CUSTOM,
] as const;
export type ChatColumnWidthMode = (typeof CHAT_COLUMN_WIDTH_MODES)[number];

export const DEFAULT_CHAT_COLUMN_WIDTH: ChatColumnWidthMode = CHAT_COLUMN_WIDTH_AUTO;

/** 0.4.5 早期「宽屏放大」开关的持久化字段与取值；读到时迁移到对话区宽度。 */
export const LEGACY_CHAT_WIDE_SCALE_KEY = "chatWideScale";
const LEGACY_CHAT_WIDE_SCALE_MIGRATION: Record<string, ChatColumnWidthMode> = {
  auto: CHAT_COLUMN_WIDTH_AUTO,
  off: CHAT_COLUMN_WIDTH_STANDARD,
};

/**
 * 0.4.5 早期五选项（自动 / 标准 / 较宽 56rem / 最宽 64rem）里已撤掉的取值。较宽沿用 `wide`
 * 这个值、上限改为 72rem，不用迁移；最宽并入宽。
 */
const LEGACY_CHAT_COLUMN_WIDTH_MIGRATION: Record<string, ChatColumnWidthMode> = {
  widest: CHAT_COLUMN_WIDTH_WIDE,
};

function isChatColumnWidthMode(value: unknown): value is ChatColumnWidthMode {
  return CHAT_COLUMN_WIDTH_MODES.some((mode) => mode === value);
}

/**
 * 持久化值 → 对话区宽度。新字段优先，已撤掉的旧值（最宽）并入宽；只有旧开关时按
 * auto → 自动、off → 标准迁移；都没有或值非法时回到默认（自动）。
 */
export function resolveChatColumnWidth(value: unknown, legacy?: unknown): ChatColumnWidthMode {
  if (isChatColumnWidthMode(value)) return value;
  if (typeof value === "string" && Object.hasOwn(LEGACY_CHAT_COLUMN_WIDTH_MIGRATION, value)) {
    return LEGACY_CHAT_COLUMN_WIDTH_MIGRATION[value];
  }
  if (typeof legacy === "string" && legacy in LEGACY_CHAT_WIDE_SCALE_MIGRATION) {
    return LEGACY_CHAT_WIDE_SCALE_MIGRATION[legacy];
  }
  return DEFAULT_CHAT_COLUMN_WIDTH;
}

/**
 * 自定义列宽（px）的上下限与默认值。
 * - 下限 560：输入框外框 `p-3` 加边框每侧约 13px，列宽 560 时操作栏约 534px，仍高于
 *   `ChatInputActionBar` 切紧凑布局的 520px，模型选择、附件、发送等按钮完整显示。
 * - 上限 3840：只防持久化里的异常值；实际列宽另由 CSS 夹到对话栏可用宽度（容器宽减内边距），
 *   拖动时也按可用宽度夹取，所以「上限就是容器宽度」。
 * - 默认 768：与标准档 48rem（16px 根字号）相同。
 */
export const CHAT_COLUMN_CUSTOM_MIN_PX = 560;
export const CHAT_COLUMN_CUSTOM_MAX_PX = 3840;
export const DEFAULT_CHAT_COLUMN_CUSTOM_WIDTH_PX = 768;

/** 把自定义列宽夹到 [下限, min(上限, 可用宽度)] 并取整；可用宽度比下限还窄时取下限（CSS 再夹）。 */
export function clampChatColumnCustomWidth(
  px: number,
  availPx: number = CHAT_COLUMN_CUSTOM_MAX_PX,
): number {
  const upper = Math.max(CHAT_COLUMN_CUSTOM_MIN_PX, Math.min(CHAT_COLUMN_CUSTOM_MAX_PX, availPx));
  return Math.round(Math.min(upper, Math.max(CHAT_COLUMN_CUSTOM_MIN_PX, px)));
}

/** 持久化值 → 自定义列宽；不是有限数字时回到默认，越界的夹到上下限。 */
export function resolveChatColumnCustomWidth(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return DEFAULT_CHAT_COLUMN_CUSTOM_WIDTH_PX;
  }
  return clampChatColumnCustomWidth(value);
}

/** 设成自定义宽度时写进 store 的字段：模式切到自定义，列宽夹取后保存。 */
export function customChatColumnWidthState(px: number) {
  return {
    chatColumnWidth: CHAT_COLUMN_WIDTH_CUSTOM as ChatColumnWidthMode,
    chatColumnCustomWidthPx: clampChatColumnCustomWidth(px),
  };
}

/** 「恢复默认」（双击手柄、设置页按钮）写进 store 的字段：回到默认模式，自定义列宽也回默认。 */
export const DEFAULT_CHAT_COLUMN_WIDTH_STATE = {
  chatColumnWidth: DEFAULT_CHAT_COLUMN_WIDTH,
  chatColumnCustomWidthPx: DEFAULT_CHAT_COLUMN_CUSTOM_WIDTH_PX,
} as const;

/** 对话字体：默认跟随显示设置里的字体，其余三类在对话视图里覆盖。 */
export const CHAT_FONT_FAMILY_DEFAULT = "default";
export const CHAT_FONT_FAMILY_MODES = [CHAT_FONT_FAMILY_DEFAULT, "sans", "serif", "mono"] as const;
export type ChatFontFamilyMode = (typeof CHAT_FONT_FAMILY_MODES)[number];
export type ChatFontFamilyOverride = Exclude<ChatFontFamilyMode, typeof CHAT_FONT_FAMILY_DEFAULT>;

export function resolveChatFontFamily(value: unknown): ChatFontFamilyMode {
  return CHAT_FONT_FAMILY_MODES.find((mode) => mode === value) ?? CHAT_FONT_FAMILY_DEFAULT;
}
