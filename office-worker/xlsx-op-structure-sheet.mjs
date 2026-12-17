/**
 * 插删行列：被改的那张工作表自身的 XML（单元格搬位、列定义、合并区、条件格式、数据验证、
 * 自动筛选、超链接、选区、分页符、忽略错误）。公式文本统一在 xlsx-op-structure.mjs 里改。
 */

import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";
import { materializeSharedFormulas } from "./xlsx-formula-text.mjs";
import { MAX_COL, MAX_ROW, REF_AXIS, REF_CHANGE, parseRangeText, shiftIndex, shiftRangeText, shiftSpan, shiftSqref } from "./xlsx-ref-shift.mjs";
import { parseSheetRows, renderSheetRows, replaceLiteral, setOpenAttr } from "./xlsx-sheet-rows.mjs";
import { attr, tagRe } from "./xlsx-xml.mjs";

const FALLBACK_CELL = "A1";

function overflowCheck(model, change) {
  if (change.mode !== REF_CHANGE.INSERT) return;
  const limit = (change.axis === REF_AXIS.ROW ? MAX_ROW : MAX_COL) - change.count;
  const pushedOff =
    change.axis === REF_AXIS.ROW
      ? model.rows.some((row) => row.r > limit && row.cells.length > 0)
      : model.rows.some((row) => row.cells.some((cell) => cell.col > limit));
  if (pushedOff) {
    throw new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_INVALID, "insert would push non-empty cells off the end of the sheet");
  }
}

/** 单元格搬位：删除带里的行 / 格去掉，其后的前移；插入点及以后的后移。 */
function moveCells(model, change) {
  if (change.axis === REF_AXIS.ROW) {
    model.rows = model.rows
      .map((row) => {
        const r = shiftIndex(row.r, change);
        return r === null ? null : { ...row, r };
      })
      .filter(Boolean);
    return;
  }
  for (const row of model.rows) {
    row.cells = row.cells
      .map((cell) => {
        const col = shiftIndex(cell.col, change);
        return col === null ? null : { ...cell, col };
      })
      .filter(Boolean);
  }
}

/** 数组公式 `<f t="array" ref=…>` 的范围跟着搬。 */
function shiftArrayRefs(model, change) {
  for (const row of model.rows) {
    for (const cell of row.cells) {
      cell.xml = cell.xml.replace(/<f\b(?=[^>]*\bt="array")[^>]*>/, (open) => {
        const ref = attr(open, "ref");
        const next = ref ? shiftRangeText(ref, change) : null;
        return next ? setOpenAttr(open, "ref", next) : open;
      });
    }
  }
}

function shiftCols(xml, change) {
  if (change.axis !== REF_AXIS.COL) return xml;
  const next = xml.replace(/<col\b[^>]*\/>/g, (tag) => {
    const span = shiftSpan(Number(attr(tag, "min")), Number(attr(tag, "max")), change);
    return span ? setOpenAttr(setOpenAttr(tag, "min", String(span[0])), "max", String(span[1])) : "";
  });
  return next.replace(/<cols>\s*<\/cols>/, "");
}

/** 带 count 属性的容器（mergeCells、dataValidations）：逐个改子元素，空了整段去掉。 */
function rewriteCounted(xml, container, child, mapChild) {
  return xml.replace(tagRe(container, "g"), (block) => {
    const children = [...block.matchAll(tagRe(child, "g"))].map((m) => mapChild(m[0])).filter(Boolean);
    if (children.length === 0) return "";
    const open = block.match(new RegExp(`^<${container}\\b[^>]*>`))[0];
    return `${setOpenAttr(open, "count", String(children.length))}${children.join("")}</${container}>`;
  });
}

function shiftMerges(xml, change) {
  return rewriteCounted(xml, "mergeCells", "mergeCell", (tag) => {
    const next = shiftRangeText(attr(tag, "ref"), change);
    const ref = next ? parseRangeText(next) : null;
    if (!ref?.to || (ref.from.row === ref.to.row && ref.from.col === ref.to.col)) return null;
    return setOpenAttr(tag, "ref", next);
  });
}

function shiftSqrefBlocks(xml, change) {
  const cf = xml.replace(tagRe("conditionalFormatting", "g"), (block) => {
    const open = block.match(/^<conditionalFormatting\b[^>]*>/)[0];
    const sqref = shiftSqref(attr(open, "sqref"), change);
    return sqref ? replaceLiteral(block, open, setOpenAttr(open, "sqref", sqref)) : "";
  });
  const dv = rewriteCounted(cf, "dataValidations", "dataValidation", (tag) => {
    const open = tag.match(/^<dataValidation\b[^>]*>/)[0];
    const sqref = shiftSqref(attr(open, "sqref"), change);
    return sqref ? replaceLiteral(tag, open, setOpenAttr(open, "sqref", sqref)) : null;
  });
  const x14 = dv.replace(/<(x14:conditionalFormatting|x14:dataValidation)\b[\s\S]*?<\/\1>/g, (block) => {
    const sqref = block.match(/<xm:sqref>([\s\S]*?)<\/xm:sqref>/);
    if (!sqref) return block;
    const next = shiftSqref(sqref[1], change);
    return next ? replaceLiteral(block, sqref[0], `<xm:sqref>${next}</xm:sqref>`) : "";
  });
  return x14.replace(/<ignoredError\b[^>]*\/>/g, (tag) => {
    const sqref = shiftSqref(attr(tag, "sqref"), change);
    return sqref ? setOpenAttr(tag, "sqref", sqref) : "";
  });
}

/** 自动筛选：范围跟着搬；插删列时 filterColumn 的 colId（相对筛选区左列，0 基）一起换算。 */
function shiftAutoFilter(xml, change) {
  return xml.replace(tagRe("autoFilter"), (block) => {
    const open = block.match(/^<autoFilter\b[^>]*>/)[0];
    const before = parseRangeText(attr(open, "ref"));
    const nextRef = shiftRangeText(attr(open, "ref"), change);
    if (!before || !nextRef) return nextRef === null ? "" : block;
    const after = parseRangeText(nextRef);
    let next = replaceLiteral(block, open, setOpenAttr(open, "ref", nextRef));
    if (change.axis === REF_AXIS.COL) {
      next = next.replace(tagRe("filterColumn", "g"), (column) => {
        const abs = shiftIndex(before.from.col + Number(attr(column, "colId")), change);
        if (abs === null) return "";
        const columnOpen = column.match(/^<filterColumn\b[^>]*>/)[0];
        return `${setOpenAttr(columnOpen, "colId", String(abs - after.from.col))}${column.slice(columnOpen.length)}`;
      });
    }
    return next;
  });
}

function shiftViewAndLinks(xml, change) {
  const links = xml
    .replace(/<hyperlink\b[^>]*\/>/g, (tag) => {
      const next = shiftRangeText(attr(tag, "ref"), change);
      return next ? setOpenAttr(tag, "ref", next) : "";
    })
    .replace(/<hyperlinks>\s*<\/hyperlinks>/, "")
    // 排序状态只是提示（重新排序时用），整块被删时原样留着，Excel 打开不报错。
    .replace(/<(?:sortState|sortCondition)\b[^>]*>/g, (tag) => {
      const next = attr(tag, "ref") ? shiftRangeText(attr(tag, "ref"), change) : null;
      return next ? setOpenAttr(tag, "ref", next) : tag;
    });
  const selection = links.replace(/<selection\b[^>]*\/>/g, (tag) => {
    const active = attr(tag, "activeCell") ? shiftRangeText(attr(tag, "activeCell"), change) || FALLBACK_CELL : null;
    const sqref = attr(tag, "sqref") ? shiftSqref(attr(tag, "sqref"), change) || active || FALLBACK_CELL : null;
    return setOpenAttr(setOpenAttr(tag, "activeCell", active), "sqref", sqref);
  });
  return selection.replace(/<dimension\b[^>]*\/>/, (tag) => setOpenAttr(tag, "ref", shiftRangeText(attr(tag, "ref"), change) || FALLBACK_CELL));
}

/** 分页符：rowBreaks 的 brk id 是行号、colBreaks 是列号（都 1 基，指分页符之前那一行 / 列）。 */
function shiftBreaks(xml, change) {
  const container = change.axis === REF_AXIS.ROW ? "rowBreaks" : "colBreaks";
  return xml.replace(tagRe(container), (block) => {
    const brks = [...block.matchAll(/<brk\b[^>]*\/>/g)]
      .map((m) => {
        const id = shiftIndex(Number(attr(m[0], "id")), change);
        return id === null ? null : setOpenAttr(m[0], "id", String(id));
      })
      .filter(Boolean);
    if (brks.length === 0) return "";
    const manual = brks.filter((tag) => attr(tag, "man") === "1").length;
    const open = setOpenAttr(setOpenAttr(block.match(/^<\w+\b[^>]*>/)[0], "count", String(brks.length)), "manualBreakCount", String(manual));
    return `${open}${brks.join("")}</${container}>`;
  });
}

/** 被改表的 XML → 新 XML（公式文本不在这里改）。 */
export function shiftTargetSheetXml(xml, change) {
  const model = parseSheetRows(xml);
  overflowCheck(model, change);
  materializeSharedFormulas(model);
  moveCells(model, change);
  shiftArrayRefs(model, change);
  const head = shiftViewAndLinks(shiftCols(model.head, change), change);
  const tail = shiftBreaks(shiftViewAndLinks(shiftAutoFilter(shiftSqrefBlocks(shiftMerges(model.tail, change), change), change), change), change);
  return renderSheetRows({ ...model, head, tail });
}
