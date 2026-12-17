/**
 * PPT ChangeSet 定位：slide_index → 幻灯片 part，shape_id → p:sp / p:graphicFrame（cNvPr@id），
 * paragraph_id / run_id → 段落 / run。所有位置都是相对幻灯片 XML 的绝对偏移，
 * 定位不到一律抛 OFFICE_TARGET_NOT_FOUND，不静默跳过。
 *
 * id 口径与 inspect 和前端 PPT 模型一致（pptxModel.ts / pptxTable.ts / pptxParagraph.ts）：
 *   文本框段落   `<shape_id>-p<段序号>`（txBody 内全部 a:p，文档顺序）
 *   表格段落     `<shape_id>-r<行>c<列>-p<段序号>`（a:tbl 直接子 a:tr、a:tr 直接子 a:tc）
 *   run          `<paragraph_id>-r<a:p 子元素序号>`（序号含 a:pPr，与 DOM children 一致）
 */
import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";
import { directChildren, outermostElements } from "./ooxml-scan.mjs";
import { SLIDE_XML_RE, TAG } from "./pptx-constants.mjs";

const TEXT_PARAGRAPH_RE = /^p(\d+)$/;
const CELL_PARAGRAPH_RE = /^r(\d+)c(\d+)-p(\d+)$/;
const RUN_ID_RE = /^r(\d+)$/;
const CNVPR_RE = /<p:cNvPr\b[^>]*>/;
const ID_ATTR_RE = /\sid="([^"]*)"/;
const NAME_ATTR_RE = /\sname="([^"]*)"/;
const RUN_LIKE = new Set([TAG.RUN, TAG.BREAK]);

export function notFound(message) {
  return new OfficeWorkerError(OFFICE_WORKER_ERROR.TARGET_NOT_FOUND, message);
}

export function slideNames(zip) {
  return Object.keys(zip.files)
    .filter((name) => SLIDE_XML_RE.test(name))
    .sort((a, b) => Number(a.match(SLIDE_XML_RE)[1]) - Number(b.match(SLIDE_XML_RE)[1]));
}

export function slidePart(names, slideIndex) {
  const part = Number.isInteger(slideIndex) ? names[slideIndex] : undefined;
  if (!part) throw notFound(`slide_index ${slideIndex} out of range (slide_count=${names.length})`);
  return part;
}

function shift(items, base) {
  return items.map((item) => ({ ...item, start: item.start + base, end: item.end + base }));
}

function cNvPrAttr(xml, re) {
  return xml.match(CNVPR_RE)?.[0].match(re)?.[1] ?? null;
}

/** 幻灯片上所有带 cNvPr 的文本框与图形框（含组内），文档顺序。 */
export function slideShapes(slideXml) {
  const all = [
    ...outermostElements(slideXml, TAG.SHAPE),
    ...outermostElements(slideXml, TAG.GRAPHIC_FRAME),
  ].sort((a, b) => a.start - b.start);
  return all.map((el) => ({
    ...el,
    id: cNvPrAttr(el.xml, ID_ATTR_RE),
    name: cNvPrAttr(el.xml, NAME_ATTR_RE) ?? "",
    isTable: el.xml.startsWith(`<${TAG.GRAPHIC_FRAME}`),
  }));
}

export function findShape(slideXml, shapeId) {
  const shape = slideShapes(slideXml).find((s) => s.id !== null && s.id === String(shapeId ?? ""));
  if (!shape) throw notFound(`shape_id ${shapeId} not found on slide`);
  return shape;
}

function bodyParagraphs(containerXml, base) {
  const body = outermostElements(containerXml, "p:txBody")[0] ?? outermostElements(containerXml, "a:txBody")[0];
  if (!body) return [];
  return shift(outermostElements(body.xml, TAG.PARAGRAPH), base + body.start);
}

function tableCells(shape) {
  const tbl = outermostElements(shape.xml, TAG.TABLE)[0];
  if (!tbl) return [];
  const rows = directChildren(tbl.xml).filter((c) => c.name === TAG.ROW);
  return rows.map((row) =>
    directChildren(row.xml)
      .filter((c) => c.name === TAG.CELL)
      .map((cell) => ({ ...cell, start: shape.start + tbl.start + row.start + cell.start })),
  );
}

/** 形状内全部段落（带 inspect 口径的 paragraph_id），绝对偏移。 */
export function shapeParagraphs(shape) {
  if (!shape.isTable) {
    return bodyParagraphs(shape.xml, shape.start).map((p, i) => ({ ...p, id: `${shape.id}-p${i}` }));
  }
  const out = [];
  tableCells(shape).forEach((cells, r) => {
    cells.forEach((cell, c) => {
      bodyParagraphs(cell.xml, cell.start).forEach((p, i) => {
        out.push({ ...p, id: `${shape.id}-r${r}c${c}-p${i}` });
      });
    });
  });
  return out;
}

function validParagraphSuffix(shape, paragraphId) {
  const prefix = `${shape.id}-`;
  if (!paragraphId.startsWith(prefix)) return false;
  const rest = paragraphId.slice(prefix.length);
  return shape.isTable ? CELL_PARAGRAPH_RE.test(rest) : TEXT_PARAGRAPH_RE.test(rest);
}

export function findParagraph(shape, paragraphId) {
  const id = String(paragraphId ?? "");
  const hit = validParagraphSuffix(shape, id) ? shapeParagraphs(shape).find((p) => p.id === id) : null;
  if (!hit) throw notFound(`paragraph_id ${paragraphId} not found in shape ${shape.id}`);
  return hit;
}

/**
 * run 定位：返回 a:p 的直接子元素（a:r / a:br，偏移相对段落 XML）。
 * 段落没有任何 run 时，前端模型合成 `-r0` 空 run，此时返回 `{ synthetic: true }`，
 * 样式写到 a:endParaRPr 上。
 */
export function findRun(paragraph, runId) {
  const prefix = `${paragraph.id}-`;
  const id = String(runId ?? "");
  const index = id.startsWith(prefix) ? Number(id.slice(prefix.length).match(RUN_ID_RE)?.[1]) : NaN;
  const children = directChildren(paragraph.xml);
  const child = Number.isInteger(index) ? children[index] : undefined;
  if (child && RUN_LIKE.has(child.name)) return child;
  const hasRuns = children.some((c) => RUN_LIKE.has(c.name));
  if (index === 0 && !hasRuns) return { synthetic: true };
  throw notFound(`run_id ${runId} not found in paragraph ${paragraph.id}`);
}
