/**
 * 截图框选标注窗口的具名常量。
 *
 * 坐标约定：选区与标注一律存「本屏物理像素」整数；CSS 像素只在指针换算和界面摆放时出现。
 * 带 `_CSS_PX` 后缀的是 CSS 像素，用到画布上时乘以本屏缩放（scale_factor）换成物理像素。
 */

/** i18n 命名空间。 */
export const SCREENSHOT_I18N_NS = "screenshot";

/** 标注工具。 */
export const ANNOTATION_TOOL = {
  RECT: "rect",
  ARROW: "arrow",
  TEXT: "text",
  /** 涂抹马赛克：圆形笔刷沿拖动轨迹打码，笔触分三档。 */
  MOSAIC: "mosaic",
  /** 框选马赛克：拖出一个矩形，框内整块打码，松手算一笔。 */
  MOSAIC_BOX: "mosaic-box",
} as const;
export type AnnotationTool = (typeof ANNOTATION_TOOL)[keyof typeof ANNOTATION_TOOL];

/** 需要选颜色的工具（马赛克取原图颜色，不用选）。 */
export const COLORED_TOOLS: readonly AnnotationTool[] = [
  ANNOTATION_TOOL.RECT,
  ANNOTATION_TOOL.ARROW,
  ANNOTATION_TOOL.TEXT,
];

/**
 * 标注颜色：红、黄、蓝、绿。画进截图的内容色，不随应用主题变，所以是固定色值而不是主题 token。
 */
export const ANNOTATION_COLOR = {
  RED: "#ef4444",
  YELLOW: "#f59e0b",
  BLUE: "#3b82f6",
  GREEN: "#22c55e",
} as const;
export type AnnotationColor = (typeof ANNOTATION_COLOR)[keyof typeof ANNOTATION_COLOR];

/** 颜色行的顺序与对应的 i18n 键（读屏用）。 */
export const ANNOTATION_COLOR_OPTIONS: readonly { color: AnnotationColor; labelKey: string }[] = [
  { color: ANNOTATION_COLOR.RED, labelKey: "color.red" },
  { color: ANNOTATION_COLOR.YELLOW, labelKey: "color.yellow" },
  { color: ANNOTATION_COLOR.BLUE, labelKey: "color.blue" },
  { color: ANNOTATION_COLOR.GREEN, labelKey: "color.green" },
];

export const DEFAULT_ANNOTATION_COLOR: AnnotationColor = ANNOTATION_COLOR.RED;

/** 矩形与箭头的线宽（CSS 像素，固定一档）。 */
export const STROKE_WIDTH_CSS_PX = 3;
/** 箭头头部两翼长度 = 线宽 × 该倍数。 */
export const ARROW_HEAD_LENGTH_RATIO = 5;
/** 箭头头部两翼与杆的夹角（弧度）。 */
export const ARROW_HEAD_ANGLE_RAD = Math.PI / 7;

/** 文字字号（CSS 像素）、字重、字体栈、行高倍数。预览输入框与画布用同一组值。 */
export const TEXT_FONT_CSS_PX = 18;
export const TEXT_FONT_WEIGHT = 600;
export const TEXT_FONT_STACK = "system-ui, sans-serif";
export const TEXT_LINE_HEIGHT = 1.25;

/** 马赛克格子边长（物理像素），每格取原图该格的平均色。 */
export const MOSAIC_BLOCK_PX = 12;
/** 涂抹马赛克的笔触档位。 */
export const MOSAIC_BRUSH = {
  SMALL: "small",
  MEDIUM: "medium",
  LARGE: "large",
} as const;
export type MosaicBrush = (typeof MOSAIC_BRUSH)[keyof typeof MOSAIC_BRUSH];

/** 笔触档位：画笔直径与工具条上示意圆点的直径（CSS 像素），以及读屏用的 i18n 键。 */
export const MOSAIC_BRUSH_OPTIONS: readonly {
  brush: MosaicBrush;
  diameterCssPx: number;
  dotCssPx: number;
  labelKey: string;
}[] = [
  { brush: MOSAIC_BRUSH.SMALL, diameterCssPx: 16, dotCssPx: 6, labelKey: "brush.small" },
  { brush: MOSAIC_BRUSH.MEDIUM, diameterCssPx: 28, dotCssPx: 10, labelKey: "brush.medium" },
  { brush: MOSAIC_BRUSH.LARGE, diameterCssPx: 48, dotCssPx: 15, labelKey: "brush.large" },
];

export const DEFAULT_MOSAIC_BRUSH: MosaicBrush = MOSAIC_BRUSH.MEDIUM;

/** 框选马赛克拖动中的虚线框：线宽与虚线段长（CSS 像素）、颜色（画在冻结帧上，固定白色）。 */
export const MOSAIC_BOX_OUTLINE_CSS_PX = 1.5;
export const MOSAIC_BOX_DASH_CSS_PX = 6;
export const MOSAIC_BOX_OUTLINE_COLOR = "#ffffff";

/** 拖动多少 CSS 像素以内算「点了一下」，不生成选区。 */
export const CLICK_SLOP_CSS_PX = 3;
/** 矩形宽高、箭头长度小于这个物理像素数时丢弃（误点）。 */
export const MIN_SHAPE_PX = 4;

/** 选区手柄边长与命中半径（CSS 像素）。 */
export const HANDLE_SIZE_CSS_PX = 8;
export const HANDLE_HIT_CSS_PX = 7;

/** 工具条、尺寸标签与选区之间的间距（CSS 像素）。 */
export const TOOLBAR_GAP_CSS_PX = 8;
export const SIZE_LABEL_GAP_CSS_PX = 4;

/** 导出格式。 */
export const EXPORT_MIME = "image/png";
