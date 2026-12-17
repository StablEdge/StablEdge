/**
 * PPT ChangeSet op → 幻灯片 XML 改写。每个 op 先按 id 定位（pptx-locate.mjs），
 * 定位不到抛 OFFICE_TARGET_NOT_FOUND；op.kind 不认识或作用对象不对抛 OFFICE_OP_UNSUPPORTED。
 */
import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";
import { PPTX_OP } from "./pptx-constants.mjs";
import { findParagraph, findRun, findShape, notFound, shapeParagraphs } from "./pptx-locate.mjs";
import { cloneParagraphWithText, rewriteParagraphText } from "./pptx-text.mjs";
import {
  setParagraphAlign,
  styleEndParagraph,
  styleRunElement,
  styleWholeParagraph,
} from "./pptx-style.mjs";

const LINE_BREAK = "\n";

function unsupported(message) {
  return new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_UNSUPPORTED, message);
}

function splice(xml, start, end, insert) {
  return `${xml.slice(0, start)}${insert}${xml.slice(end)}`;
}

function replaceParagraph(slideXml, op, fn) {
  const shape = findShape(slideXml, op.shape_id);
  const paragraph = findParagraph(shape, op.paragraph_id);
  return splice(slideXml, paragraph.start, paragraph.end, fn(paragraph));
}

function setRunStyle(slideXml, op) {
  return replaceParagraph(slideXml, op, (paragraph) => {
    const run = findRun(paragraph, op.run_id);
    if (run.synthetic) return styleEndParagraph(paragraph.xml, op);
    return splice(paragraph.xml, run.start, run.end, styleRunElement(run.xml, op));
  });
}

function textShapeParagraphs(slideXml, op) {
  const shape = findShape(slideXml, op.shape_id);
  if (shape.isTable) {
    throw unsupported(`${op.kind} only targets text boxes; shape ${op.shape_id} is a table/graphic frame, use paragraph ops`);
  }
  const paragraphs = shapeParagraphs(shape);
  if (paragraphs.length === 0) throw notFound(`shape ${op.shape_id} has no text body`);
  return paragraphs;
}

/** 文本框整串替换：按 "\n" 分段，逐段保留原段落与 run 格式；多出的段沿用最后一段格式。 */
function replaceShapeText(slideXml, op) {
  const paragraphs = textShapeParagraphs(slideXml, op);
  const lines = String(op.text ?? "").split(LINE_BREAK);
  const last = paragraphs[paragraphs.length - 1];
  const rewritten = paragraphs.slice(0, lines.length).map((p, i) => rewriteParagraphText(p.xml, lines[i]));
  const extra = lines.slice(paragraphs.length).map((line) => cloneParagraphWithText(last.xml, line));
  return splice(slideXml, paragraphs[0].start, last.end, [...rewritten, ...extra].join(""));
}

/** 文本框级样式：字符格式施加到每一段的每个 run，align 给出时同时改每一段对齐。 */
function setShapeStyle(slideXml, op) {
  const paragraphs = textShapeParagraphs(slideXml, op);
  let xml = slideXml;
  for (const p of [...paragraphs].reverse()) {
    let next = styleWholeParagraph(p.xml, op);
    if (op.align) next = setParagraphAlign(next, op.align);
    xml = splice(xml, p.start, p.end, next);
  }
  return xml;
}

const STYLE_HANDLERS = {
  [PPTX_OP.SET_SHAPE_STYLE]: setShapeStyle,
  [PPTX_OP.SET_PARAGRAPH_STYLE]: (xml, op) =>
    replaceParagraph(xml, op, (p) => setParagraphAlign(p.xml, op.align)),
  [PPTX_OP.SET_RUN_STYLE]: setRunStyle,
};

const TEXT_HANDLERS = {
  [PPTX_OP.REPLACE_TEXT]: replaceShapeText,
  [PPTX_OP.REPLACE_PARAGRAPH_TEXT]: (xml, op) =>
    replaceParagraph(xml, op, (p) => rewriteParagraphText(p.xml, op.text)),
};

/**
 * 同一 ChangeSet 里所有 id 都指向「应用前」的文件（Agent 从 inspect 拿、前端从原模型拿）。
 * run_id 是 a:p 子元素序号，补 a:pPr 或文本改写拆出 a:br 都会让后面的序号漂移，
 * 所以先做 run 级样式，再做段落 / 文本框样式，最后改文本；同级保持原顺序。
 */
const OP_PRIORITY = {
  [PPTX_OP.SET_RUN_STYLE]: 0,
  [PPTX_OP.SET_SHAPE_STYLE]: 1,
  [PPTX_OP.SET_PARAGRAPH_STYLE]: 1,
  [PPTX_OP.REPLACE_PARAGRAPH_TEXT]: 2,
  [PPTX_OP.REPLACE_TEXT]: 2,
};
const UNKNOWN_PRIORITY = -1;

export function orderOps(ops) {
  return ops
    .map((op, index) => ({ op, index, rank: OP_PRIORITY[op?.kind] ?? UNKNOWN_PRIORITY }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((item) => item.op);
}

export function applyOp(slideXml, op) {
  const handler = STYLE_HANDLERS[op?.kind] ?? TEXT_HANDLERS[op?.kind];
  if (!handler) throw unsupported(`unsupported pptx op kind: ${op?.kind}`);
  return handler(slideXml, op);
}
