/**
 * Excel 选区标注的常量。底色用选区工具栏统一的 `EDITOR_ANNOTATION_FILL_VAR`（与 md 高亮同色）；
 * 表格里高亮盖在格子上面，再按比例混透明，免得浅色主题下盖住字。边框用同色系的实色。
 */
import type { AnnotationColor } from "../../editor/markdown-annotations/constants";

/** 标注边框色变量名（与 md 标注色块 .sd-annotation-swatch 同源）；画布按名字读计算值。 */
export const XLSX_ANNOTATION_STROKE_VAR: Record<AnnotationColor, string> = {
  yellow: "--warning",
  green: "--success",
  blue: "--info",
  red: "--danger",
};

/** 底色的不透明度（百分比；DOM 用 color-mix，画布换算成 globalAlpha）。 */
export const XLSX_ANNOTATION_FILL_PERCENT = 60;

/** 画布装饰的绘制顺序：在填充柄（20）、公式引用（30）、格式刷（40）之下。 */
export const XLSX_ANNOTATION_DECORATION_ORDER = 10;
export const XLSX_ANNOTATION_DECORATION_ID = "xlsx-annotations";

/** Canvas 选区工具栏向 worker 取文字的格数上限；超过只给「表名 A1:B2」，Agent 按引用自己读。 */
export const XLSX_TOOLBAR_TEXT_MAX_CELLS = 20_000;

/** 标注高亮在旧网格里的层级：盖过格子（活动格 z-20 除外），低于冻结的行头列头和筛选下拉。 */
export const XLSX_ANNOTATION_Z_CLASS = "z-10";
