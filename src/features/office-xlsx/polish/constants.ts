/**
 * Excel 画布批 4（打磨）的常量：缩放档位、公式引用着色、多选区、高对比。
 * 行列一律 0 基（见设计附录 A.0）；A1 文本只在公式和给用户看的文字里出现。
 */

/** Excel 工作表上限：1,048,576 行 × 16,384 列（XFD）。 */
export const XLSX_MAX_ROW_INDEX = 1_048_575;
export const XLSX_MAX_COL_INDEX = 16_383;

// ---- 缩放 ----
export const XLSX_ZOOM_MIN = 0.1;
export const XLSX_ZOOM_MAX = 4;
export const XLSX_ZOOM_DEFAULT = 1;
/** Ctrl+滚轮 / Ctrl+加减号的档位（照 Excel 的常用比例）。 */
export const XLSX_ZOOM_STEPS: readonly number[] = [
  0.1, 0.25, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4,
];
/** 比例比较用的容差，避免 0.67 这类小数在浮点下比较出错。 */
export const XLSX_ZOOM_EPSILON = 0.001;
/** 缩放比例保留到百分之一。 */
export const XLSX_ZOOM_PRECISION = 100;
/** 滚轮每累计这么多像素算一档；触控板的小增量会累加，不会一下跳很多档。 */
export const XLSX_ZOOM_WHEEL_PX_PER_STEP = 100;
/** WheelEvent.deltaMode：0 像素、1 行、2 页，换算成像素。 */
export const XLSX_WHEEL_LINE_PX = 40;
export const XLSX_WHEEL_PAGE_PX = 800;
export const XLSX_WHEEL_DELTA_MODE_LINE = 1;
export const XLSX_WHEEL_DELTA_MODE_PAGE = 2;
/** 状态栏缩放条：左半段 10%～100%，右半段 100%～400%（照 Excel）。 */
export const XLSX_ZOOM_SLIDER_MID = 0.5;
/** 缩放条 <input type="range"> 的步长（位置 0～1）。 */
export const XLSX_ZOOM_SLIDER_STEP = 0.001;
/** 拖缩放条靠近 100% 时吸附。 */
export const XLSX_ZOOM_SLIDER_SNAP = 0.02;
/** 屏幕中间的比例提示停留时间。 */
export const XLSX_ZOOM_TOAST_MS = 1000;
/**
 * 键盘缩放只认 Ctrl+Alt+= / Ctrl+Alt+-（同 Excel 365，A.8「11-19 16:2x」）；Ctrl+= / Ctrl+- / Ctrl+0
 * 是 Excel 的插入 / 删除单元格、隐藏列，留给批 3。按 KeyboardEvent.code 认，不受键盘布局和 Alt 改字符影响。
 */
export const XLSX_ZOOM_IN_KEY_CODES: ReadonlySet<string> = new Set(["Equal", "NumpadAdd"]);
export const XLSX_ZOOM_OUT_KEY_CODES: ReadonlySet<string> = new Set(["Minus", "NumpadSubtract"]);
/** 本机记住缩放比例的文件数上限，超出按最近使用淘汰。 */
export const XLSX_ZOOM_MEMORY_MAX_ENTRIES = 200;

// ---- 公式引用着色 ----
/** 引用色循环个数，对应主题变量 --xlsx-ref-1 ～ --xlsx-ref-8。 */
export const XLSX_REF_COLOR_COUNT = 8;
export const XLSX_REF_COLOR_VAR_PREFIX = "--xlsx-ref-";
export const XLSX_FORMULA_PREFIX = "=";
export const XLSX_SHEET_SEPARATOR = "!";
export const XLSX_RANGE_SEPARATOR = ":";
export const XLSX_SHEET_QUOTE = "'";
export const XLSX_STRING_QUOTE = '"';
/** 光标前一个非空字符是这些时，点格子 = 插入引用（Excel 的「点选」模式）。 */
export const XLSX_POINT_MODE_TRIGGERS: ReadonlySet<string> = new Set([
  "=",
  "(",
  ",",
  ";",
  "+",
  "-",
  "*",
  "/",
  "^",
  "&",
  "<",
  ">",
  ":",
  "%",
  "{",
]);

// ---- 多选区 ----
/** 多选区最多这么多块（Excel 没有硬上限，这里防止误操作把统计算爆）。 */
export const XLSX_MULTI_RANGE_MAX = 512;
export const XLSX_MULTI_RANGE_ERROR = {
  CUT_MULTI: "cut_multi_ranges",
  COPY_SHAPE: "copy_ranges_shape",
  TOO_MANY: "too_many_ranges",
} as const;
export type XlsxMultiRangeError =
  (typeof XLSX_MULTI_RANGE_ERROR)[keyof typeof XLSX_MULTI_RANGE_ERROR];

// ---- 系统高对比 ----
export const XLSX_FORCED_COLORS_QUERY = "(forced-colors: active)";
/** 对比度主题之间切换时只有深浅会变，靠它触发重读系统色。 */
export const XLSX_DARK_SCHEME_QUERY = "(prefers-color-scheme: dark)";
/** CSS 系统色关键字（CSS Color 4），实现里只用关键字，不写死色值。 */
export const XLSX_SYSTEM_COLOR = {
  CANVAS: "Canvas",
  CANVAS_TEXT: "CanvasText",
  HIGHLIGHT: "Highlight",
  HIGHLIGHT_TEXT: "HighlightText",
  GRAY_TEXT: "GrayText",
  BUTTON_FACE: "ButtonFace",
  BUTTON_TEXT: "ButtonText",
  LINK_TEXT: "LinkText",
  FIELD: "Field",
  FIELD_TEXT: "FieldText",
} as const;
export type XlsxSystemColorKeyword = (typeof XLSX_SYSTEM_COLOR)[keyof typeof XLSX_SYSTEM_COLOR];
/** 高对比下活动格框加粗到 3 CSS 像素（平时 2）。 */
export const XLSX_FORCED_ACTIVE_BORDER_PX = 3;
/** PointerEvent.button 的主键（左键）。 */
export const XLSX_PRIMARY_BUTTON = 0;
/** 对象选择框手柄边长（CSS 像素，不随缩放变）。 */
export const XLSX_OBJECT_HANDLE_PX = 8;
/** 指针移动不到这么多 CSS 像素算点击，不发移动 op。 */
export const XLSX_OBJECT_DRAG_THRESHOLD_PX = 3;
/** 方向键移动对象的步长（逻辑像素）。 */
export const XLSX_OBJECT_NUDGE_PX = 1;

// ---- 填充柄 ----
export const XLSX_OP_FILL_RANGE = "xlsx_fill_range";
export const XLSX_OP_MOVE_RANGE = "xlsx_move_range";
export const XLSX_FILL_MODE = { AUTO: "auto", SERIES: "series" } as const;
/** 画出来的手柄边长、能按中的范围边长（CSS 像素，不随缩放变）。 */
export const XLSX_FILL_HANDLE_PX = 6;
export const XLSX_FILL_HANDLE_HIT_PX = 12;
/** 拖动预览虚线。 */
export const XLSX_FILL_PREVIEW_DASH = [3, 3];
export const XLSX_FILL_PREVIEW_WIDTH_PX = 1;
/** 叠加装饰的顺序：填充柄画在复制虚线之上、公式引用框之下。 */
export const XLSX_FILL_DECORATION_ORDER = 20;
export const XLSX_FILL_CURSOR = "crosshair";

// ---- 表格上的公式引用框 ----
export const XLSX_REF_BORDER_PX = 2;
/** 引用框底色的不透明度（高对比不画底色）。 */
export const XLSX_REF_FILL_ALPHA = 0.12;
export const XLSX_REF_DECORATION_ORDER = 30;

// ---- 读屏播报 ----
/** 选区 / 切表 / 编辑态变化后静默这么久才播一次（按住方向键时只播最后一格）。 */
export const XLSX_A11Y_ANNOUNCE_DEBOUNCE_MS = 200;
