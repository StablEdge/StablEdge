/**
 * xlsx_move_range 在工作表 XML 上的部分（批 4）：搬格子、合并区 / 条件格式 / 数据验证 / 超链接 / 忽略错误 /
 * 批注跟着走，目标区原有的被覆盖。引用怎么改、哪些算「在源区里」「被覆盖」只看 xlsx-move-range.mjs。
 * 位置 1 基（与 xlsx-sheet-rows.mjs、xlsx-ref-shift.mjs 同口径）。
 *
 * 0.4.5 先不做、明确拒绝（OP_UNSUPPORTED，写任何部件之前抛）：
 * - 跨表搬动时源区里有条件格式、数据验证、超链接、批注（要在目标表新建这些块，后续补）；
 * - 源区或目标区碰到表格（ListObject）；源区或目标区切开数组公式。
 * 不随格子走的：图片等浮动对象、行高列宽、数据透视缓存源（与 Excel 的默认「随单元格改变位置」不同，后续补）。
 */

import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";
import { rectContains, rectText, rectsIntersect, splitSqrefForMove } from "./xlsx-move-range.mjs";
import { relatedParts } from "./xlsx-op-structure-parts.mjs";
import { parseRangeText } from "./xlsx-ref-shift.mjs";
import { ensureRow, replaceLiteral, rowIndexMap, setOpenAttr } from "./xlsx-sheet-rows.mjs";
import { attr, tagRe } from "./xlsx-xml.mjs";

const TABLE_REL = "/table";
const COMMENTS_REL = "/comments";
const VML_REL = "/vmlDrawing";
const THREADED_REL = "/threadedComment";
const ARRAY_F_RE = /<f\b(?=[^>]*\bt="array")[^>]*>/;
/** mergeCells 之后的元素（OOXML CT_Worksheet 顺序）：新建 mergeCells 时插在第一个出现的这些元素前面。 */
const AFTER_MERGE_TAGS = Object.freeze([
  "phoneticPr", "conditionalFormatting", "dataValidations", "hyperlinks", "printOptions", "pageMargins",
  "pageSetup", "headerFooter", "rowBreaks", "colBreaks", "customProperties", "cellWatches", "ignoredErrors",
  "smartTags", "drawing", "legacyDrawing", "legacyDrawingHF", "picture", "oleObjects", "controls",
  "webPublishItems", "tableParts", "extLst",
]);
/** 旧式批注框 x:Anchor 八个数里列、行所在的下标（左列, 左偏, 上行, 上偏, 右列, 右偏, 下行, 下偏）。 */
const VML_ANCHOR_COLS = Object.freeze([0, 4]);
const VML_ANCHOR_ROWS = Object.freeze([2, 6]);
const VML_ANCHOR_LENGTH = 8;

function unsupported(message) {
  return new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_UNSUPPORTED, `xlsx_move_range: ${message}`);
}

function rectOfText(text) {
  const ref = parseRangeText(text);
  if (!ref) return null;
  const to = ref.to ?? ref.from;
  return {
    top: Math.min(ref.from.row, to.row),
    left: Math.min(ref.from.col, to.col),
    bottom: Math.max(ref.from.row, to.row),
    right: Math.max(ref.from.col, to.col),
  };
}

function inRect(row, col, rect) {
  return row >= rect.top && row <= rect.bottom && col >= rect.left && col <= rect.right;
}

/** 工作表里全部合并区地址（planMoveRange 检查切开用）。 */
export function sheetMerges(xml) {
  return [...String(xml).matchAll(/<mergeCell\b[^>]*\/?>/g)].map((m) => attr(m[0], "ref")).filter(Boolean);
}

/** 表格碰到源区或目标区时拒绝。 */
export function checkTables(parts, sheet, rects) {
  for (const path of relatedParts(parts, sheet.path, TABLE_REL)) {
    const open = (parts.read(path) ?? "").match(/<table\b[^>]*>/)?.[0];
    const box = open ? rectOfText(attr(open, "ref")) : null;
    if (box && rects.some((rect) => rectsIntersect(box, rect))) throw unsupported(`range touches table ${path}; not supported yet`);
  }
}

/** 数组公式被源区或目标区切开时拒绝（Excel：不能更改数组的某一部分）。 */
export function checkArrays(model, rects) {
  for (const row of model.rows) {
    for (const cell of row.cells) {
      const open = cell.xml.match(ARRAY_F_RE)?.[0];
      const box = open ? rectOfText(attr(open, "ref")) : null;
      if (box && rects.some((rect) => rectsIntersect(box, rect) && !rectContains(rect, box))) {
        throw unsupported(`range cuts through array formula ${attr(open, "ref")}`);
      }
    }
  }
}

/** 从源表模型里取出源区的格（原地删掉），返回 [{ row, col, xml }]，位置是搬动前的。 */
export function takeCells(model, rect) {
  const taken = [];
  for (const row of model.rows) {
    if (row.r < rect.top || row.r > rect.bottom) continue;
    row.cells = row.cells.filter((cell) => {
      if (cell.col < rect.left || cell.col > rect.right) return true;
      taken.push({ row: row.r, col: cell.col, xml: cell.xml });
      return false;
    });
  }
  return taken;
}

/** 搬过来的格放进目标表模型（目标区先已清空）；数组公式的 ref 跟着平移。 */
export function placeCells(model, cells, plan) {
  const index = rowIndexMap(model);
  for (const cell of cells) {
    const row = ensureRow(model, index, cell.row + plan.dRow);
    const xml = cell.xml.replace(ARRAY_F_RE, (open) => {
      const box = rectOfText(attr(open, "ref"));
      if (!box) return open;
      const moved = { top: box.top + plan.dRow, left: box.left + plan.dCol, bottom: box.bottom + plan.dRow, right: box.right + plan.dCol };
      return setOpenAttr(open, "ref", rectText(moved));
    });
    row.cells.push({ col: cell.col + plan.dCol, xml });
  }
}

/**
 * 一张表上的区域型属性按搬动重排。`sameSheet` 时搬走的部分留在本表；跨表时合并区交给调用方加到目标表，
 * 其余（条件格式、数据验证、超链接）有搬走的部分就拒绝；忽略错误提示直接丢掉。
 * 返回 { xml, movedMerges }。
 */
export function relocateSheetAreas(xml, sheetName, plan, sameSheet) {
  const movedMerges = [];
  const relocate = (sqref, kind) => {
    const { keep, moved } = splitSqrefForMove(sqref, sheetName, plan);
    if (sameSheet) return [...keep, ...moved].join(" ");
    if (moved.length > 0 && kind === "merge") movedMerges.push(...moved);
    else if (moved.length > 0 && kind !== "hint") throw unsupported(`moving ${kind} to another sheet is not supported yet`);
    return keep.join(" ");
  };
  const counted = (text, container, child, field, kind) =>
    text.replace(tagRe(container, "g"), (block) => {
      const items = [...block.matchAll(tagRe(child, "g"))]
        .map((m) => {
          const open = m[0].match(new RegExp(`^<${child}\\b[^>]*>`))[0];
          const next = relocate(attr(open, field), kind);
          return next ? replaceLiteral(m[0], open, setOpenAttr(open, field, next)) : null;
        })
        .filter(Boolean);
      if (items.length === 0) return "";
      const open = block.match(new RegExp(`^<${container}\\b[^>]*>`))[0];
      const countedOpen = attr(open, "count") ? setOpenAttr(open, "count", String(items.length)) : open;
      return `${countedOpen}${items.join("")}</${container}>`;
    });
  let next = counted(xml, "mergeCells", "mergeCell", "ref", "merge");
  next = counted(next, "dataValidations", "dataValidation", "sqref", "data validation");
  next = counted(next, "hyperlinks", "hyperlink", "ref", "hyperlink");
  next = counted(next, "ignoredErrors", "ignoredError", "sqref", "hint");
  next = next.replace(tagRe("conditionalFormatting", "g"), (block) => {
    const open = block.match(/^<conditionalFormatting\b[^>]*>/)[0];
    const sqref = relocate(attr(open, "sqref"), "conditional formatting");
    return sqref ? replaceLiteral(block, open, setOpenAttr(open, "sqref", sqref)) : "";
  });
  next = next.replace(/<(x14:conditionalFormatting|x14:dataValidation)\b[\s\S]*?<\/\1>/g, (block) => {
    const m = block.match(/<xm:sqref>([\s\S]*?)<\/xm:sqref>/);
    if (!m) return block;
    const sqref = relocate(m[1], "conditional formatting");
    return sqref ? replaceLiteral(block, m[0], `<xm:sqref>${sqref}</xm:sqref>`) : "";
  });
  return { xml: next, movedMerges };
}

/** 把合并区加到工作表（tail 部分）：已有 mergeCells 就追加，否则按元素顺序新建。 */
export function appendMerges(tail, refs) {
  if (refs.length === 0) return tail;
  const cells = refs.map((ref) => `<mergeCell ref="${ref}"/>`).join("");
  const existing = tail.match(tagRe("mergeCells"));
  if (existing) {
    const open = existing[0].match(/^<mergeCells\b[^>]*>/)[0];
    const count = sheetMerges(existing[0]).length + refs.length;
    const body = existing[0].slice(open.length, -"</mergeCells>".length);
    return replaceLiteral(tail, existing[0], `${setOpenAttr(open, "count", String(count))}${body}${cells}</mergeCells>`);
  }
  const block = `<mergeCells count="${refs.length}">${cells}</mergeCells>`;
  const at = AFTER_MERGE_TAGS.map((tag) => tail.search(new RegExp(`<${tag}\\b`))).filter((i) => i >= 0);
  const pos = at.length > 0 ? Math.min(...at) : tail.lastIndexOf("</worksheet>");
  return pos < 0 ? `${tail}${block}` : `${tail.slice(0, pos)}${block}${tail.slice(pos)}`;
}

/** 目标表的 dimension 撑到包含目标区。 */
export function widenDimension(head, rect) {
  return head.replace(/<dimension\b[^>]*\/>/, (tag) => {
    const box = rectOfText(attr(tag, "ref"));
    if (!box) return tag;
    const union = {
      top: Math.min(box.top, rect.top),
      left: Math.min(box.left, rect.left),
      bottom: Math.max(box.bottom, rect.bottom),
      right: Math.max(box.right, rect.right),
    };
    return setOpenAttr(tag, "ref", rectText(union));
  });
}

function moveRefElements(xml, tag, plan) {
  return xml.replace(tagRe(tag, "g"), (element) => {
    const open = element.match(new RegExp(`^<${tag}\\b[^>]*>`))[0];
    const box = rectOfText(attr(open, "ref"));
    if (!box || !rectContains(plan.src, box)) return element;
    const moved = { top: box.top + plan.dRow, left: box.left + plan.dCol, bottom: box.bottom + plan.dRow, right: box.right + plan.dCol };
    return replaceLiteral(element, open, setOpenAttr(open, "ref", rectText(moved)));
  });
}

function readPos(block, tag) {
  return Number(block.match(new RegExp(`<${tag}>(\\d+)</${tag}>`))?.[1] ?? NaN);
}

function moveVml(xml, plan) {
  return xml.replace(/<v:shape\b[\s\S]*?<\/v:shape>/g, (shape) => {
    if (!/ObjectType="Note"/.test(shape)) return shape;
    const row = readPos(shape, "x:Row") + 1;
    const col = readPos(shape, "x:Column") + 1;
    if (!Number.isFinite(row) || !Number.isFinite(col) || !inRect(row, col, plan.src)) return shape;
    return shape
      .replace(/<x:Row>\d+<\/x:Row>/, `<x:Row>${row - 1 + plan.dRow}</x:Row>`)
      .replace(/<x:Column>\d+<\/x:Column>/, `<x:Column>${col - 1 + plan.dCol}</x:Column>`)
      .replace(/<x:Anchor>([^<]*)<\/x:Anchor>/, (whole, text) => {
        const nums = text.split(",").map((piece) => Number(piece.trim()));
        if (nums.length !== VML_ANCHOR_LENGTH || nums.some((n) => !Number.isFinite(n))) return whole;
        for (const i of VML_ANCHOR_COLS) nums[i] = Math.max(0, nums[i] + plan.dCol);
        for (const i of VML_ANCHOR_ROWS) nums[i] = Math.max(0, nums[i] + plan.dRow);
        return `<x:Anchor>${nums.join(", ")}</x:Anchor>`;
      });
  });
}

/** 源区里有批注吗（跨表搬动时拒绝用）。 */
export function hasNotesIn(parts, sheet, rect) {
  return [COMMENTS_REL, THREADED_REL].some((kind) =>
    relatedParts(parts, sheet.path, kind).some((path) =>
      [...(parts.read(path) ?? "").matchAll(/<(?:comment|threadedComment)\b[^>]*>/g)].some((m) => {
        const box = rectOfText(attr(m[0], "ref"));
        return box !== null && rectContains(rect, box);
      }),
    ),
  );
}

/** 同表搬动：源区里的批注、旧式批注框、线程批注跟着格子走（目标区原有的批注保留）。返回要写的 [path, xml]。 */
export function moveSheetNotes(parts, sheet, plan) {
  const writes = [];
  const kinds = [
    [COMMENTS_REL, (xml) => moveRefElements(xml, "comment", plan)],
    [THREADED_REL, (xml) => moveRefElements(xml, "threadedComment", plan)],
    [VML_REL, (xml) => moveVml(xml, plan)],
  ];
  for (const [kind, move] of kinds) {
    for (const path of relatedParts(parts, sheet.path, kind)) {
      const xml = parts.read(path);
      const next = xml === null ? xml : move(xml);
      if (next !== xml) writes.push([path, next]);
    }
  }
  return writes;
}
