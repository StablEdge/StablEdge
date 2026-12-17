/**
 * 对话里的产物画廊（方案 C：单张大图卡 + 横向缩略图条）的样式常量。
 * 颜色只用主题 token，深浅色由 index.css 的变量切换，不写 dark: 也不写死色值。
 */
import { TOOL_IMAGE_SINGLE_IMG_CLASS } from "../../components/Chat/chatCards/toolImageLayout";
import { ARTIFACT_SOURCE } from "./constants";

/** 缩略图条一块：176（w-44）宽，预览面 120 高；4 块加 3 个间距（10）正好放进 48rem 的对话列。 */
export const ARTIFACT_TILE_WIDTH_PX = 176;
export const ARTIFACT_TILE_GAP_PX = 10;
/** 键盘 / 箭头一次滚动的距离：一块加一个间距。 */
export const ARTIFACT_STRIP_STEP_PX = ARTIFACT_TILE_WIDTH_PX + ARTIFACT_TILE_GAP_PX;
/** 判断是否已滚到头的容差（缩放下 scrollLeft 会有小数）。 */
export const ARTIFACT_STRIP_EDGE_EPSILON_PX = 1;
export const ARTIFACT_TILE_IMG_WIDTH = 176;
export const ARTIFACT_TILE_IMG_HEIGHT = 120;
export const ARTIFACT_GLYPH_ICON_SIZE = 36;
export const ARTIFACT_GALLERY_ICON_SIZE = 14;

/** 来源角标的色点：已生成绿、已修改浅品牌蓝、已找到蓝、参考灰、调研报告品牌色。 */
export const ARTIFACT_SOURCE_DOT_CLASS: Readonly<Record<string, string>> = {
  [ARTIFACT_SOURCE.GENERATED]: "bg-success",
  [ARTIFACT_SOURCE.MODIFIED]: "bg-brand-300",
  [ARTIFACT_SOURCE.FOUND]: "bg-info",
  [ARTIFACT_SOURCE.REFERENCE]: "bg-fg-subtle",
  [ARTIFACT_SOURCE.SUBAGENT_REPORT]: "bg-brand",
};
export const ARTIFACT_SOURCE_DOT_DEFAULT_CLASS = "bg-fg-subtle";

export const ARTIFACT_SOURCE_BADGE_CLASS =
  "pointer-events-none absolute left-2 top-2 z-[1] inline-flex h-5 items-center gap-1 rounded-full bg-scrim-soft px-2 text-micro text-on-scrim backdrop-blur-sm";
export const ARTIFACT_SOURCE_DOT_BASE_CLASS = "h-1.5 w-1.5 shrink-0 rounded-full";

// ---- 单张大图卡 ----
/** 最宽 512（32rem），随图收缩；按钮行比图宽时以按钮行为准。 */
export const ARTIFACT_PREVIEW_CARD_CLASS =
  "flex w-fit min-w-0 max-w-[min(32rem,100%)] flex-col overflow-hidden rounded-xl border border-line bg-surface";
export const ARTIFACT_PREVIEW_FRAME_CLASS =
  "relative flex cursor-zoom-in items-center justify-center bg-surface-elevated focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus disabled:cursor-default";
/** 与工具图片网格的单张同一规则：原比例，最高 min(30rem, 50vh)。 */
export const ARTIFACT_PREVIEW_IMG_CLASS = TOOL_IMAGE_SINGLE_IMG_CLASS;
/** 加载中 / 读不到时的占位（16:9 截图缩略图的显示尺寸，矮窗口里随 vh 缩）。 */
export const ARTIFACT_PREVIEW_PLACEHOLDER_CLASS =
  "flex aspect-video w-[32rem] max-w-full max-h-[min(30rem,50vh)] flex-col items-center justify-center gap-2 text-caption text-fg-muted";
/**
 * 标题和副信息叠在预览底部（Q-280 C2，用户选的「照抄版」）：渐变、字色、内边距和生图卡的
 * 提示词浮层（ImageToolCallCard 的 PROMPT_OVERLAY_CLASS）一致，只是常显。
 */
const CAPTION_OVERLAY_BASE =
  "pointer-events-none absolute inset-x-0 bottom-0 min-w-0 bg-gradient-to-t from-scrim to-transparent px-2 pb-1.5 pt-4 text-left text-on-scrim";
export const ARTIFACT_PREVIEW_CAPTION_CLASS = CAPTION_OVERLAY_BASE;
export const ARTIFACT_PREVIEW_TITLE_CLASS = "block truncate text-body font-medium";
export const ARTIFACT_PREVIEW_META_CLASS = "mt-0.5 block truncate text-micro text-on-scrim/80";
export const ARTIFACT_PREVIEW_BAR_CLASS = "flex flex-wrap items-center gap-0.5 px-1.5 pb-1.5 pt-1";
const TEXT_BUTTON_BASE =
  "inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-caption transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:pointer-events-none disabled:opacity-40";
export const ARTIFACT_TEXT_BUTTON_CLASS = `${TEXT_BUTTON_BASE} text-fg-secondary hover:bg-surface-hover hover:text-fg`;
export const ARTIFACT_TEXT_BUTTON_PRIMARY_CLASS = `${TEXT_BUTTON_BASE} font-medium text-brand hover:bg-brand-soft hover:text-brand-hover`;
export const ARTIFACT_ICON_BUTTON_CLASS =
  "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-focus";

// ---- 缩略图条 ----
export const ARTIFACT_TILE_CLASS =
  "group relative flex w-44 shrink-0 cursor-pointer flex-col overflow-hidden rounded-xl border border-line bg-surface text-left transition-[border-color,box-shadow] duration-200 hover:border-brand-border hover:shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-focus aria-disabled:cursor-default";
export const ARTIFACT_TILE_PREVIEW_CLASS = "relative h-[7.5rem] w-full shrink-0 overflow-hidden";
export const ARTIFACT_TILE_IMG_CLASS = "block h-full w-full object-cover object-top";
export const ARTIFACT_TILE_GLYPH_CLASS =
  "flex h-full flex-col items-center justify-center gap-2 px-2.5 text-center text-micro text-fg-muted";
export const ARTIFACT_TILE_SNIPPET_CLASS =
  "h-full overflow-hidden whitespace-pre bg-surface-elevated pb-2 pl-3 pr-2.5 pt-8 font-mono text-micro leading-4 text-fg-muted";
/**
 * 悬停 / 键盘聚焦时预览底部换成操作条：原有的 3 个（插件包 4 个）图标按钮全部摆出来，再加「⋯」。
 * 最多 6 个 24 宽的按钮加 5 个间距正好放进 176 宽的小块。标题层同时淡出，两层不同时出现。
 */
export const ARTIFACT_TILE_OVERLAY_CLASS =
  "absolute inset-x-0 bottom-0 flex items-center gap-1 bg-gradient-to-t from-scrim to-transparent px-1.5 pb-1.5 pt-5 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100";
const TILE_ICON_BUTTON_BASE =
  "inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:pointer-events-none disabled:opacity-40";
export const ARTIFACT_TILE_OVERLAY_ICON_CLASS = `${TILE_ICON_BUTTON_BASE} bg-on-scrim/20 text-on-scrim hover:bg-on-scrim/30`;
export const ARTIFACT_TILE_OVERLAY_PRIMARY_CLASS = `${TILE_ICON_BUTTON_BASE} bg-brand text-on-accent hover:bg-brand-hover`;
export const ARTIFACT_TILE_OVERLAY_MORE_CLASS = `${ARTIFACT_TILE_OVERLAY_ICON_CLASS} ml-auto`;
export const ARTIFACT_TILE_CAPTION_CLASS = `${CAPTION_OVERLAY_BASE} transition-opacity duration-150 group-hover:opacity-0 group-focus-within:opacity-0`;
export const ARTIFACT_TILE_TITLE_CLASS = "truncate text-caption font-medium";
export const ARTIFACT_TILE_META_CLASS = "truncate text-micro text-on-scrim/80";

export const ARTIFACT_STRIP_SCROLLER_CLASS =
  "flex gap-2.5 overflow-x-auto scroll-smooth pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden";
const STRIP_FADE_BASE = "pointer-events-none absolute inset-y-0 z-[2] w-10 to-transparent";
export const ARTIFACT_STRIP_FADE_LEFT_CLASS = `${STRIP_FADE_BASE} left-0 bg-gradient-to-r from-chat-surface`;
export const ARTIFACT_STRIP_FADE_RIGHT_CLASS = `${STRIP_FADE_BASE} right-0 bg-gradient-to-l from-chat-surface`;
/** 箭头竖直对准预览面中线（120 / 2 = 3.75rem）。 */
const STRIP_ARROW_BASE =
  "absolute top-[3.75rem] z-[3] inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full border border-line bg-surface-elevated text-fg-secondary shadow-md transition-colors hover:bg-surface-hover hover:text-fg";
export const ARTIFACT_STRIP_ARROW_LEFT_CLASS = `${STRIP_ARROW_BASE} left-1`;
export const ARTIFACT_STRIP_ARROW_RIGHT_CLASS = `${STRIP_ARROW_BASE} right-1`;

export const ARTIFACT_GALLERY_HEAD_CLASS =
  "mb-2 flex items-center gap-1.5 text-caption text-fg-muted";
export const ARTIFACT_GALLERY_HEAD_TITLE_CLASS = "font-medium text-fg-secondary";
export const ARTIFACT_GALLERY_HEAD_LINK_CLASS =
  "ml-auto inline-flex items-center gap-0.5 rounded-md px-1 text-fg-muted transition-colors hover:text-brand focus:outline-none focus-visible:ring-2 focus-visible:ring-focus";
