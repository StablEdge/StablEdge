/** 图片标注编辑器的常量表（工具、快捷键、颜色、粗细、字号、交互阈值）。 */
import { MEDIA_PNG_EXTENSION, MEDIA_PNG_MIME } from "../viewer/mediaViewerConstants";

export const ANNOTATOR_TOOLS = ["select", "text", "ellipse", "rect", "pen", "arrow"] as const;
export type AnnotatorTool = (typeof ANNOTATOR_TOOLS)[number];

export const DEFAULT_ANNOTATOR_TOOL: AnnotatorTool = "rect";

/** 单字母快捷键（小写比较）。 */
export const ANNOTATOR_TOOL_SHORTCUTS: Readonly<Record<AnnotatorTool, string>> = {
  select: "v",
  text: "t",
  ellipse: "o",
  rect: "r",
  pen: "p",
  arrow: "a",
};

export const UNDO_KEY = "z";
export const REDO_ALT_KEY = "y";
export const ESCAPE_KEY = "Escape";
export const DELETE_KEYS: readonly string[] = ["Delete", "Backspace"];

/** 撤销步数上限（视觉稿四-3：最多 100 步）。 */
export const ANNOTATOR_HISTORY_LIMIT = 100;

/**
 * 颜色表。色值取视觉稿的固定导出值，画进图片后不随主题变化，所以不用 CSS 变量。
 * `mono` 是「黑白」合一色块：再点一次在黑、白之间切换。
 */
export const ANNOTATOR_COLOR_IDS = ["red", "orange", "yellow", "green", "blue", "mono"] as const;
export type AnnotatorColorId = (typeof ANNOTATOR_COLOR_IDS)[number];

export const ANNOTATOR_COLOR_RED = "#ef4444";
export const ANNOTATOR_COLOR_BLACK = "#111111";
export const ANNOTATOR_COLOR_WHITE = "#ffffff";

export const ANNOTATOR_COLOR_VALUES: Readonly<Record<Exclude<AnnotatorColorId, "mono">, string>> = {
  red: ANNOTATOR_COLOR_RED,
  orange: "#f59e0b",
  yellow: "#facc15",
  green: "#22c55e",
  blue: "#3b82f6",
};

export const MONO_SWATCH_BACKGROUND = `linear-gradient(135deg, ${ANNOTATOR_COLOR_WHITE} 50%, ${ANNOTATOR_COLOR_BLACK} 50%)`;

export const DEFAULT_ANNOTATOR_COLOR = ANNOTATOR_COLOR_RED;

/** 线宽 3 档：值为参考尺寸下的原图像素，实际按图片长边放大（见 `sizeScaleFor`）。 */
export const LINE_WIDTH_TIERS = ["thin", "medium", "thick"] as const;
export type LineWidthTier = (typeof LINE_WIDTH_TIERS)[number];
export const LINE_WIDTH_BASE_PX: Readonly<Record<LineWidthTier, number>> = {
  thin: 2,
  medium: 4,
  thick: 8,
};
/** 工具栏里线宽预览条的高度（屏幕像素）。 */
export const LINE_WIDTH_PREVIEW_PX: Readonly<Record<LineWidthTier, number>> = {
  thin: 2,
  medium: 4,
  thick: 6,
};
export const DEFAULT_LINE_WIDTH_TIER: LineWidthTier = "medium";

/** 字号 3 档：同上，参考尺寸下的原图像素。 */
export const FONT_SIZE_TIERS = ["small", "medium", "large"] as const;
export type FontSizeTier = (typeof FONT_SIZE_TIERS)[number];
export const FONT_SIZE_BASE_PX: Readonly<Record<FontSizeTier, number>> = {
  small: 18,
  medium: 28,
  large: 40,
};
/** 字号按钮的展示字级（语义 token）。 */
export const FONT_SIZE_PREVIEW_CLASS: Readonly<Record<FontSizeTier, string>> = {
  small: "text-caption",
  medium: "text-body",
  large: "text-subtitle",
};
export const DEFAULT_FONT_SIZE_TIER: FontSizeTier = "medium";

/**
 * 线宽 / 字号的参考长边：长边超过它的大图按比例放大笔画，
 * 否则 4K 截图缩小显示后标注细得看不见。
 */
export const SIZE_SCALE_REFERENCE_LONG_SIDE = 1280;
export const SIZE_SCALE_MIN = 1;

export const TEXT_FONT_FAMILY =
  'system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", "PingFang SC", sans-serif';
export const TEXT_FONT_WEIGHT = 600;
export const TEXT_LINE_HEIGHT_RATIO = 1.25;
/** 无法测量文字（无 2D 上下文）时按字号估算字宽。 */
export const TEXT_ESTIMATED_CHAR_WIDTH_RATIO = 0.6;
export const TEXT_LINE_SEPARATOR = "\n";

/** 箭头头部：长度 = max(最小值, 线宽 × 倍率)，两翼与杆夹角。 */
export const ARROW_HEAD_MIN_LENGTH_PX = 10;
export const ARROW_HEAD_WIDTH_RATIO = 4;
export const ARROW_HEAD_ANGLE_RAD = Math.PI / 6;
/** Shift 时箭头角度吸附的步长（45°）。 */
export const ARROW_SNAP_STEP_RAD = Math.PI / 4;

/** 以下交互阈值都是屏幕像素，使用时除以显示缩放换成原图像素。 */
export const HIT_TOLERANCE_SCREEN_PX = 6;
export const MIN_SHAPE_DRAG_SCREEN_PX = 3;
export const PEN_MIN_POINT_DISTANCE_SCREEN_PX = 2;
export const SELECTION_PADDING_SCREEN_PX = 4;
export const SELECTION_HANDLE_SCREEN_PX = 8;
export const SELECTION_STROKE_SCREEN_PX = 1;
export const TEXT_BOX_MIN_WIDTH_SCREEN_PX = 80;
export const TEXT_BOX_EXTRA_WIDTH_SCREEN_PX = 16;

/** 选中框颜色从主题变量读取，读不到时回落。 */
export const SELECTION_COLOR_CSS_VAR = "--brand-500";
export const SELECTION_COLOR_FALLBACK = "#1677ff";
export const SELECTION_HANDLE_FILL = ANNOTATOR_COLOR_WHITE;

/** 适配容器时最大放大倍数：小图不放大，避免糊。 */
export const MAX_FIT_SCALE = 1;

export const EXPORT_MIME_TYPE = MEDIA_PNG_MIME;
export const EXPORT_FILE_EXTENSION = `.${MEDIA_PNG_EXTENSION}`;
export const SHAPE_ID_PREFIX = "shape";
