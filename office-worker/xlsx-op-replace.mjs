/**
 * xlsx_replace_text：全部替换。只改常量格（数字、文本，含共享字符串和内联字符串），
 * 公式格、逻辑值、错误值跳过。替换后的格一律写回成内联字符串或数字，原样式保留。
 * 富文本共享字符串替换后变成纯文本（各段的字体差异会丢，与多数轻量编辑器一致）。
 */

import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";
import { NO_LAYOUT_CHANGE, readSharedStringList, resolveSheet, rewritePart, sheetList } from "./xlsx-op-parts.mjs";
import { MAX_COL, MAX_ROW } from "./xlsx-ref-shift.mjs";
import { cellOpenTag, parseBox, parseSheetRows, renderSheetRows, setOpenAttr } from "./xlsx-sheet-rows.mjs";
import { attr, cellValue, escapeXml } from "./xlsx-xml.mjs";

const NUMBER_RE = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const REPLACEABLE_TYPES = new Set(["", "n", "s", "inlineStr", "str"]);

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 替换规则 → (text) => 新文本；没命中返回 null。 */
export function makeReplacer(op) {
  const find = String(op?.find ?? "");
  if (!find) throw new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_INVALID, "find must not be empty");
  const replace = String(op?.replace ?? "");
  const flags = op?.match_case === true ? "" : "i";
  if (op?.whole_cell === true) {
    const whole = new RegExp(`^${escapeRegExp(find)}$`, flags);
    return (text) => (whole.test(text) ? replace : null);
  }
  const any = new RegExp(escapeRegExp(find), `g${flags}`);
  return (text) => {
    any.lastIndex = 0;
    if (!any.test(text)) return null;
    any.lastIndex = 0;
    return text.replace(any, () => replace);
  };
}

/** 新的常量格：数字写 `<v>`，其余写内联字符串（以 = 开头也按文本，绝不变成公式）。 */
export function constantCellXml(cellXml, text) {
  const open = setOpenAttr(setOpenAttr(cellOpenTag(cellXml), "t", null), "cm", null).replace(/\/>$/, ">");
  if (text === "") return `${open.slice(0, -1)}/>`;
  if (NUMBER_RE.test(text)) return `${open}<v>${text}</v></c>`;
  return `${setOpenAttr(open, "t", "inlineStr")}<is><t xml:space="preserve">${escapeXml(text)}</t></is></c>`;
}

function replaceInSheet(xml, box, replacer, sharedStrings) {
  const model = parseSheetRows(xml);
  let changed = false;
  for (const row of model.rows) {
    if (box && (row.r < box.top || row.r > box.bottom)) continue;
    for (const cell of row.cells) {
      if (box && (cell.col < box.left || cell.col > box.right)) continue;
      const type = attr(cellOpenTag(cell.xml), "t");
      if (/<f\b/.test(cell.xml) || !REPLACEABLE_TYPES.has(type)) continue;
      const text = cellValue(cell.xml.replace(/^<c\b[^>]*?(\/?)>/, (_, s) => `<c t="${type}"${s}>`), sharedStrings);
      if (text === "") continue;
      const next = replacer(text);
      if (next === null || next === text) continue;
      cell.xml = constantCellXml(cell.xml, next);
      changed = true;
    }
  }
  return changed ? renderSheetRows(model) : xml;
}

/**
 * 执行 xlsx_replace_text（注册表处理器，scope = "parts"）；sheet_id 缺省为全部工作表，
 * range 只在指定了表时可用。没有命中不算错。
 */
export function replaceText(parts, op, ctx) {
  const replacer = makeReplacer(op);
  const hasSheet = op?.sheet_id !== undefined && op?.sheet_id !== null && op.sheet_id !== "";
  if (!hasSheet && op?.range) {
    throw new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_INVALID, "range needs sheet_id");
  }
  const targets = hasSheet ? [resolveSheet(parts, ctx, op.sheet_id)] : sheetList(parts);
  const box = op?.range ? parseBox(op.range, MAX_ROW, MAX_COL) : null;
  const sharedStrings = readSharedStringList(parts);
  for (const sheet of targets) rewritePart(parts, sheet.path, (xml) => replaceInSheet(xml, box, replacer, sharedStrings));
  return NO_LAYOUT_CHANGE;
}
