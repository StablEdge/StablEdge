export const PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
export const SLIDE_XML_RE = /^ppt\/slides\/slide(\d+)\.xml$/;

/** ChangeSet op.kind（与 src-tauri/src/office_worker/types.rs::OfficeOp 一致）。 */
export const PPTX_OP = Object.freeze({
  REPLACE_TEXT: "pptx_replace_text",
  SET_SHAPE_STYLE: "pptx_set_shape_style",
  REPLACE_PARAGRAPH_TEXT: "pptx_replace_paragraph_text",
  SET_PARAGRAPH_STYLE: "pptx_set_paragraph_style",
  SET_RUN_STYLE: "pptx_set_run_style",
  ADD_COMMENT: "pptx_add_comment",
  REPLY_COMMENT: "pptx_reply_comment",
  UPDATE_COMMENT: "pptx_update_comment",
  SET_COMMENT_DONE: "pptx_set_comment_done",
  DELETE_COMMENT: "pptx_delete_comment",
});

/** inspect 里 shapes[].kind。 */
export const PPTX_SHAPE_KIND = Object.freeze({ TEXT: "text", TABLE: "table" });

export const TAG = Object.freeze({
  SHAPE: "p:sp",
  GRAPHIC_FRAME: "p:graphicFrame",
  TABLE: "a:tbl",
  ROW: "a:tr",
  CELL: "a:tc",
  PARAGRAPH: "a:p",
  PARAGRAPH_PROPS: "a:pPr",
  RUN: "a:r",
  BREAK: "a:br",
  FIELD: "a:fld",
  RUN_PROPS: "a:rPr",
  END_PARA_PROPS: "a:endParaRPr",
  TEXT: "a:t",
  LATIN: "a:latin",
  SOLID_FILL: "a:solidFill",
});

/** 新建 run 且段落没有任何可参照格式时用的 rPr（与改造前 worker 的兜底一致）。 */
export const DEFAULT_RUN_PROPS = "<a:rPr lang=\"zh-CN\"/>";
export const DEFAULT_ALIGN = "l";
export const BOOL_ON = "1";
export const UNDERLINE_ON = "sng";

/** 前端 PPT 模型给「无 run 的空段」合成的 run 序号（pptxParagraph.ts）。 */
export const SYNTHETIC_RUN_INDEX = 0;

/**
 * a:rPr / a:endParaRPr（CT_TextCharacterProperties）子元素的 schema 顺序。
 * PowerPoint 按 schema 顺序严格校验，插子元素必须落在正确位置，否则文件打不开。
 */
export const RUN_PROPS_CHILD_ORDER = [
  ["a:ln"],
  ["a:noFill", "a:solidFill", "a:gradFill", "a:blipFill", "a:pattFill", "a:grpFill"],
  ["a:effectLst", "a:effectDag"],
  ["a:highlight"],
  ["a:uLnTx", "a:uLn"],
  ["a:uFillTx", "a:uFill"],
  ["a:latin"],
  ["a:ea"],
  ["a:cs"],
  ["a:sym"],
  ["a:hlinkClick"],
  ["a:hlinkMouseOver"],
  ["a:rtl"],
  ["a:extLst"],
];
