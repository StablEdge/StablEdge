/**
 * 对话里图片网格的版式常量（截图、查看图片、生图、登记图片、MCP 图片共用）。
 *
 * 单张按原图比例完整显示：宽度最多到消息栏宽，高度不超过 {@link TOOL_IMAGE_SINGLE_MAX_HEIGHT_CLASS}，
 * 小图按自身尺寸不放大。多张用 1:1 方格，居中裁切，点开看原图。
 */

export const TOOL_IMAGE_LAYOUT_SINGLE = "single";
export const TOOL_IMAGE_LAYOUT_GRID = "grid";
export type ToolImageLayout = typeof TOOL_IMAGE_LAYOUT_SINGLE | typeof TOOL_IMAGE_LAYOUT_GRID;

/** 单张图最大高度的固定上限（rem，30rem = 480 CSS px）。 */
export const TOOL_IMAGE_SINGLE_MAX_HEIGHT_REM = 30;
/**
 * 单张图最大高度占窗口高度的上限（vh）。对话滚动区约等于窗口高度减去标题栏和输入框，
 * 取一半时，矮窗口里图片下面还能露出文字和输入框，不会一张图占满可视区。
 * 窗口高度 960 CSS px 以上时由 30rem 生效，以下按 50vh 缩。
 */
export const TOOL_IMAGE_SINGLE_MAX_HEIGHT_VH = 50;
/**
 * 单张图最大高度：min(30rem, 50vh)。必须与上面两个数值一致：Tailwind 只认源码里的完整类名，
 * 没法从数值拼。
 */
export const TOOL_IMAGE_SINGLE_MAX_HEIGHT_CLASS = "max-h-[min(30rem,50vh)]";

/**
 * 宿主缩略图长边（rem，32rem = 512 CSS px），与宿主 `thumbnail.rs` 的 `THUMBNAIL_MAX_EDGE` 一致。
 * png / jpeg 原图更大时显示的就是这张缩略图，所以生图占位按它估算最终尺寸。
 */
export const TOOL_IMAGE_THUMB_EDGE_REM = 32;

/** 单张生图占位用的宽 / 高比 CSS 变量，由组件按请求比例写进 style。 */
export const TOOL_IMAGE_RATIO_VAR = "--tool-image-ratio";
/**
 * 单张生图占位宽度：min(缩略图长边, 单张最大高度 × 宽高比)，与成图显示尺寸一致，矮窗口里随 vh 一起缩。
 * 必须与 {@link TOOL_IMAGE_THUMB_EDGE_REM}、{@link TOOL_IMAGE_SINGLE_MAX_HEIGHT_CLASS}、
 * {@link TOOL_IMAGE_RATIO_VAR} 一致（Tailwind 只认完整类名）。
 */
export const TOOL_IMAGE_RATIO_PLACEHOLDER_WIDTH_CLASS =
  "w-[min(32rem,calc(min(30rem,50vh)*var(--tool-image-ratio)))]";

/** 单张时外框随图片收缩，标签、提示词浮层贴着图片边。 */
export const TOOL_IMAGE_SINGLE_FRAME_CLASS = "w-fit max-w-full";
/** 多张时方格网格的宽度上限。 */
export const TOOL_IMAGE_GRID_FRAME_CLASS = "w-full max-w-2xl";

/**
 * 单张加载中的固定占位：32rem × 18rem（512 × 288），正好是一张 16:9 截图缩略图的
 * 显示尺寸。截图是最常见的单张图，这样大多数情况加载完不跳动；其他比例最多跳一次。
 * 确认加载失败后不再用这个占位，改成一行文字提示（见 `ToolImageFailedLine`）。
 * 高度同样受单张最大高度约束，矮窗口里占位也不会超过图片本身的上限。
 */
export const TOOL_IMAGE_SINGLE_PLACEHOLDER_CLASS = `h-72 w-[32rem] max-w-full ${TOOL_IMAGE_SINGLE_MAX_HEIGHT_CLASS}`;

/**
 * 图片组根节点上的失败标记：有图加载失败时为 `some`，全部失败时为 `all`。
 * 失败的图收成一行文字提示，外层卡片据此隐藏原本浮在图片上的标签和提示词。
 */
export const TOOL_IMAGE_FAILED_ATTR = "data-images-failed";
export const TOOL_IMAGE_FAILED_SOME = "some";
export const TOOL_IMAGE_FAILED_ALL = "all";
/** 全部失败时隐藏（只剩一行提示，右上角浮层会压住文字）。须与上面的属性名、取值一致。 */
export const TOOL_IMAGE_HIDE_WHEN_ALL_FAILED_CLASS =
  "group-has-[[data-images-failed=all]]/image-tool:hidden";
/** 有任何失败就隐藏（提示行在图片下方，贴底的浮层会压住它）。须与上面的属性名一致。 */
export const TOOL_IMAGE_HIDE_WHEN_ANY_FAILED_CLASS =
  "group-has-[[data-images-failed]]/image-tool:hidden";

/** 单张图：原尺寸显示，宽度不超过消息栏、高度不超过上限，不裁切。 */
export const TOOL_IMAGE_SINGLE_IMG_CLASS = `block h-auto w-auto max-w-full ${TOOL_IMAGE_SINGLE_MAX_HEIGHT_CLASS} object-contain`;
/** 多张图：铺满方格，居中裁切。 */
export const TOOL_IMAGE_GRID_IMG_CLASS = "h-full w-full object-cover";
export const TOOL_IMAGE_GRID_CELL_CLASS = "aspect-square w-full";
