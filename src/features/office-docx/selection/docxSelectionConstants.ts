/** Word 跨段选区的 DOM 约定、尺寸阈值与按键（接口见 .scratch-review/docx-cross-select/接口.md）。 */

/** 焦点不在编辑器里时的选区高亮（变灰，选区保留）。 */
export const DOCX_SELECTION_INACTIVE_HIGHLIGHT = "docx-selection-inactive";

/** 正文顶层段落：页面流里的 <p>（单元格段落是 div、没有 block id）。页眉页脚、文本框里的另行排除。 */
export const DOCX_PARAGRAPH_SELECTOR = "p[data-docx-block-id]";
export const DOCX_PAGE_SELECTOR = "[data-docx-page]";
export const DOCX_ANCHOR_SELECTOR = "[data-docx-anchor]";
export const DOCX_CLIP_SELECTOR = "[data-docx-clip]";

/** 按下这些地方不开始拖选：按钮、输入框、链接、页边批注栏。 */
export const DOCX_SELECTION_IGNORE_SELECTOR = [
  "button",
  "input",
  "textarea",
  "select",
  "a[href]",
  "[role='button']",
  "[data-docx-markup-rail]",
].join(",");

/** 鼠标移动不到这么多像素算单击，不算拖选。 */
export const DOCX_SELECTION_DRAG_THRESHOLD_PX = 3;
/** 落在段落外（页边、段间空白）时，找最近段落用的取点内缩量。 */
export const DOCX_SELECTION_EDGE_INSET_PX = 2;
/** Shift+上下 落在页间空白、页眉页脚时，按行高往前再探几次（够跨过页底边距 + 页间距 + 页顶边距）。 */
export const DOCX_SELECTION_LINE_PROBE_MAX = 60;
/** 隐藏接收框里放的选中文字上限（只给读屏和输入法定位用，复制走 model）。 */
export const DOCX_SELECTION_SINK_MAX_CHARS = 10000;

export const DOCX_SELECTION_KEY = {
  LEFT: "ArrowLeft",
  RIGHT: "ArrowRight",
  UP: "ArrowUp",
  DOWN: "ArrowDown",
  HOME: "Home",
  END: "End",
  ESCAPE: "Escape",
  SELECT_ALL: "a",
} as const;

export const DOCX_SELECTION_DIRECTION = { BACKWARD: -1, FORWARD: 1 } as const;
export type DocxSelectionDirection =
  (typeof DOCX_SELECTION_DIRECTION)[keyof typeof DOCX_SELECTION_DIRECTION];

/** 端点落在表格上时吸附到哪一侧：表格前一段的段末，或后一段的段首。 */
export const DOCX_SNAP_BIAS = { BEFORE: "before", AFTER: "after" } as const;
export type DocxSnapBias = (typeof DOCX_SNAP_BIAS)[keyof typeof DOCX_SNAP_BIAS];

/** 复制时段落之间、表格单元格之间的分隔。 */
export const DOCX_COPY_PARAGRAPH_SEPARATOR = "\n";
export const DOCX_COPY_CELL_SEPARATOR = "\t";
