/**
 * PPT 选区工具栏（选中对象 / 选中文字后浮出的复制、标注、引用到对话、新建对话处理）的常量。
 * 标注只留在本次打开的编辑器里：高亮画在画布上，不写进文件。
 */
import type { AnnotationColor } from "../../editor/markdown-annotations/constants";

/** 选区的两种来源：框选 / 点选的对象，或正在编辑的文本框里拖选的文字。 */
export const PPTX_SELECTION_KIND = {
  OBJECTS: "objects",
  TEXT: "text",
} as const;

/**
 * 文字标注借 Markdown 标注的高亮登记表画（同样四种颜色、同一套 `::highlight` 样式）；
 * 登记表按 owner 合并，各编辑器用自己的 owner，互不覆盖。
 */
export const PPTX_ANNOTATION_HIGHLIGHT_OWNER_PREFIX = "pptx-annotations:";

/**
 * 对象标注框的边色：底色取共用的 `EDITOR_ANNOTATION_FILL_VAR`（和文字高亮同色），
 * 但浅色主题下那几种底色很淡，压在白底幻灯片上看不出框，边线用同色系的实色。
 */
export const PPTX_ANNOTATION_FRAME_BORDER_CLASS: Record<AnnotationColor, string> = {
  yellow: "border-warning",
  green: "border-success",
  blue: "border-info",
  red: "border-danger",
};

/** 对象标注框的底色浓度（百分比）：盖在对象上，还要看得清下面的内容。 */
export const PPTX_ANNOTATION_FRAME_FILL_PCT = 30;

/** 对象标注框的边宽（CSS 像素）：比选中框细，两者叠在一起时还能分清。 */
export const PPTX_ANNOTATION_FRAME_BORDER_PX = 2;

/** 文字引用的标签文案键（editor 命名空间）：「第 N 页的文字」。 */
export const PPTX_TEXT_REFERENCE_LABEL_KEY = "office.pptx.referenceText";
