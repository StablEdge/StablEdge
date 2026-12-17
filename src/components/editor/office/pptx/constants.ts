/**
 * Office 人工编辑器（首版 PPTX）常量单一来源（零魔法值 §1.2）。
 *
 * 文案 / 画布尺寸 / EMU 换算 / 命令名集中在此，禁止散落内联。
 * 命令名是“人工命令 → ManualChangeSet”的稳定标识（见 pptxChangeSet.ts）。
 */

import { tEditor } from "../../../../i18n/t";

/** OOXML 长度单位：每英寸 EMU。 */
export const EMU_PER_INCH = 914400;
/** 每 CSS 像素 EMU（96dpi）；用于把 EMU 几何归一到设计像素坐标。 */
export const EMU_PER_PX = EMU_PER_INCH / 96;
/** OOXML 长度单位：每磅（point）EMU（914400 / 72）。 */
export const EMU_PER_POINT = 12700;
/** 运行字号缺省值（hundredths of a point，1800 = 18pt）。 */
export const DEFAULT_RUN_SIZE_HPT = 1800;
/** 字号单位换算：rPr `sz` 是 hundredths of a point。 */
export const HPT_PER_POINT = 100;

/** PowerPoint 默认幻灯片尺寸（16:9，EMU），presentation.xml 缺 sldSz 时回退。 */
export const DEFAULT_SLIDE_WIDTH_EMU = 12192000;
export const DEFAULT_SLIDE_HEIGHT_EMU = 6858000;

/** 幻灯片画布基准宽度（CSS px）；高度按真实宽高比推导。 */
export const SLIDE_CANVAS_WIDTH_PX = 720;
/** 左栏缩略图预览基准宽度（CSS px，适配 w-44 侧栏内边距）。 */
export const SLIDE_THUMB_WIDTH_PX = 144;
/** 人工 Office 编辑保存使用的快照域 thread 标识。 */
export const OFFICE_MANUAL_THREAD_ID = "office-manual";
export const SLIDE_ZOOM_MIN = 0.35;
export const SLIDE_ZOOM_MAX = 2.5;
export const SLIDE_ZOOM_STEP = 0.1;

/** 无显式几何（继承占位符）的文本框在画布上的回退内边距（占画布宽比例）。 */
export const FALLBACK_SHAPE_INSET_RATIO = 0.06;
/** 回退文本框竖向起始与行距（占画布高比例）。 */
export const FALLBACK_SHAPE_TOP_RATIO = 0.08;
export const FALLBACK_SHAPE_GAP_RATIO = 0.04;
/** 回退文本框估算行高 = 字号 px × 该比例（无几何时估高用）。 */
export const FALLBACK_LINE_HEIGHT_RATIO = 1.5;

/** 段落对齐取值（OOXML `a:pPr@algn`，缺省左对齐）。 */
export const PPTX_ALIGN = {
  LEFT: "l",
  CENTER: "ctr",
  RIGHT: "r",
  JUSTIFY: "just",
} as const;
export type PptxAlign = (typeof PPTX_ALIGN)[keyof typeof PPTX_ALIGN];

/** 文本框垂直锚定（OOXML `a:bodyPr@anchor`，缺省顶对齐）。 */
export const PPTX_ANCHOR = {
  TOP: "t",
  CENTER: "ctr",
  BOTTOM: "b",
} as const;
export type PptxAnchor = (typeof PPTX_ANCHOR)[keyof typeof PPTX_ANCHOR];

/** 表格 a:graphicData@uri：判定 graphicFrame 是否承载 a:tbl。 */
export const TABLE_GRAPHIC_DATA_URI = "http://schemas.openxmlformats.org/drawingml/2006/table";

/** 图表 a:graphicData@uri：判定 graphicFrame 是否承载 c:chart。 */
export const CHART_GRAPHIC_DATA_URI = "http://schemas.openxmlformats.org/drawingml/2006/chart";
/**
 * 无显式 dPt/系列填充时的默认配色（Office 主题 accent1–6 标准值）；
 * 优先用主题 accent，缺失再退此表。
 */
export const CHART_FALLBACK_PALETTE = [
  "#4472C4",
  "#ED7D31",
  "#A5A5A5",
  "#FFC000",
  "#5B9BD5",
  "#70AD47",
] as const;

/** 绘图区四周内边距。 */
export const CHART_PADDING = 12;
/** 图例色块边长。 */
export const CHART_LEGEND_SWATCH = 14;
/** 字号单位换算：pt → CSS px（96dpi）。 */
export const CHART_PT_TO_PX = 96 / 72;
/** 缺省图表字号（pt），用于 txPr/dLbls 未声明 sz 时。 */
export const DEFAULT_CHART_FONT_PT = 10;
/** 饼图半径占绘图区半边的比例、标签所处半径比例。 */
export const CHART_PIE_RADIUS_RATIO = 0.92;
export const CHART_PIE_LABEL_RATIO = 0.72;
/** 柱状：类别槽间留白比例、同槽内系列间留白比例。 */
export const CHART_BAR_SLOT_GAP = 0.25;
export const CHART_BAR_SERIES_GAP = 0.12;
/** 数据/类别标签默认颜色。 */
export const CHART_LABEL_COLOR = "#404040";
/** 图表标题条高、字号、颜色。 */
export const CHART_TITLE_BAND = 26;
export const CHART_TITLE_FONT = 16;
export const CHART_TITLE_COLOR = "#333333";
/** 环形图缺省挖空比例（c:holeSize 缺失时）。 */
export const DEFAULT_DOUGHNUT_HOLE_PCT = 50;
/** 柱状值轴：刻度文字留白宽（col 左 / bar 底）、类别文字留白、刻度档数、网格线色。 */
export const CHART_VALUE_GUTTER = 34;
export const CHART_CAT_BAND = 18;
export const CHART_GRID_TICKS = 4;
export const CHART_GRID_COLOR = "#ececec";
/**
 * 单元格无显式 tcPr 边框时的中性网格线兜底（未解析 tableStyle 前的近似，
 * 对应 PowerPoint「无样式·网格线」风格的细灰线）。颜色为近似值，待 tableStyle 落地后移除。
 */
export const TABLE_DEFAULT_BORDER_HEX = "#D1D5DB";
/** 默认网格线宽（EMU，约 0.75pt）。 */
export const TABLE_DEFAULT_BORDER_WIDTH_EMU = 9525;

/** 文本默认色（run 无 solidFill 且主题未解出时的兜底，约等于 tx1）。 */
export const DEFAULT_TEXT_HEX = "#000000";

/** 项目符号字形（buChar 未解析具体字符时的渲染兜底）。 */
export const BULLET_CHAR = "\u2022";
/** 段落无 lnSpc 时的 CSS line-height 兜底（单位倍数）。 */
export const PARAGRAPH_DEFAULT_LINE_HEIGHT = 1.2;
/** 百分比数值（如 100 表示 100%）→ 倍率的除数。 */
export const PERCENT_TO_RATIO = 100;
/** 粗体 / 常规字重（CSS font-weight）。 */
export const FONT_WEIGHT_BOLD = 700;
export const FONT_WEIGHT_NORMAL = 400;

/**
 * 人工编辑命令名（稳定标识，映射到 ManualChangeSet op）。
 *
 * shape 级（replace_text / set_shape_style）为过渡保留；paragraph/run 级为目标态
 * 粒度，使“同一文本框中每一行可独立增改样式”。注意这些是 ChangeSet op 的 kind
 * （前端内存结构），并非 Tauri command 名；保存落盘命令另按 office_* 域登记。
 */
export const OFFICE_COMMAND = {
  PPTX_REPLACE_TEXT: "pptx_replace_text",
  PPTX_SET_SHAPE_STYLE: "pptx_set_shape_style",
  PPTX_REPLACE_PARAGRAPH_TEXT: "pptx_replace_paragraph_text",
  PPTX_SET_PARAGRAPH_STYLE: "pptx_set_paragraph_style",
  PPTX_SET_RUN_STYLE: "pptx_set_run_style",
} as const;

/** 幻灯片标签文案：`第 N 页`。 */
export function slideLabel(oneBasedIndex: number): string {
  return tEditor("office.pptx.slideLabel", { index: oneBasedIndex });
}

/** 待保存改动计数文案。 */
export function pendingChangesLabel(count: number): string {
  return tEditor("office.pptx.pendingChanges", { count });
}
