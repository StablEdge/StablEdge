/**
 * XLSX 条件格式解析（styles.xml 的 dxfs + 工作表 conditionalFormatting）。
 *
 * - dataBar（数据条）/ colorScale（色阶）：输出区间 + 颜色，前端据区间内
 *   数值分布渲染背景；
 * - cellIs / expression / 文本类（containsText 等）：在 worker 侧逐格求值
 *   （相对引用按 Excel 语义平移），输出命中单元格列表 + dxf 差异样式。
 * 颜色 / 公式读取和 cellIs、文本类判定也给 Excel Canvas 会话的 xlsx-cf-rules.mjs 用（同一套语义）。
 */
import { evaluateSheetFormula, shiftFormulaRefs } from "./xlsx-formula.mjs";
import { attr, columnIndex, columnLabel, decodeXmlOnce, tagRe } from "./xlsx-xml.mjs";

/** 布尔规则逐格求值的单条规则上限，防止整列 sqref 造成开销失控。 */
const MAX_RULE_CELLS = 20000;

export function colorFromXml(xml) {
  const rgb = attr(xml, "rgb");
  if (!rgb) return null;
  const hex = rgb.length === 8 ? rgb.slice(2) : rgb;
  return /^[0-9a-fA-F]{6}$/.test(hex) ? `#${hex}` : null;
}

/** styles.xml 的 dxfs（条件格式差异样式）：字体加粗/颜色 + 填充色。 */
export function readDxfs(stylesXml) {
  const section = stylesXml.match(/<dxfs\b[\s\S]*?<\/dxfs>/)?.[0] ?? "";
  return [...section.matchAll(/<dxf\/>|<dxf>[\s\S]*?<\/dxf>/g)].map((match) => {
    const xml = match[0];
    const fontXml = xml.match(/<font\b[^>]*>[\s\S]*?<\/font>|<font\/>/)?.[0] ?? "";
    const fillXml = xml.match(/<fill\b[^>]*>[\s\S]*?<\/fill>/)?.[0] ?? "";
    return {
      bold: /<b\b/.test(fontXml) ? true : null,
      italic: /<i\b/.test(fontXml) ? true : null,
      color: colorFromXml(fontXml.match(/<color\b[^>]*\/?>/)?.[0] ?? ""),
      backgroundColor:
        colorFromXml(fillXml.match(/<fgColor\b[^>]*\/?>/)?.[0] ?? "") ??
        colorFromXml(fillXml.match(/<bgColor\b[^>]*\/?>/)?.[0] ?? ""),
    };
  });
}

/**
 * 工作表 XML 中的条件格式。
 * context（可选）：{ dxfs, sheet, byName }，sheet/byName 为公式引擎的表对象，
 * 提供后才会对 cellIs / expression / 文本类规则逐格求值。
 */
export function conditionalFormats(xml, context = null) {
  const list = [];
  for (const block of xml.matchAll(tagRe("conditionalFormatting", "g"))) {
    const sqref = attr(block[0], "sqref");
    if (!sqref) continue;
    for (const rule of block[0].matchAll(tagRe("cfRule", "g"))) {
      const type = attr(rule[0], "type");
      if (type === "dataBar") {
        const color = colorFromXml(rule[0].match(/<color\b[^>]*\/?>/)?.[0] ?? "");
        list.push({ sqref, kind: "data_bar", color, colors: [] });
      } else if (type === "colorScale") {
        const colors = [...rule[0].matchAll(/<color\b[^>]*\/?>/g)]
          .map((c) => colorFromXml(c[0]))
          .filter(Boolean);
        if (colors.length >= 2) list.push({ sqref, kind: "color_scale", color: null, colors });
      } else if (context) {
        const entry = booleanRuleEntry(rule[0], type, sqref, context);
        if (entry) list.push(entry);
      }
    }
  }
  return list;
}

function parseSqrefBoxes(sqref, maxRowBound) {
  const boxes = [];
  for (const part of sqref.trim().split(/\s+/)) {
    const match = part.toUpperCase().match(/^\$?([A-Z]{1,3})\$?(\d+)(?::\$?([A-Z]{1,3})\$?(\d+))?$/);
    if (!match) continue;
    const [, c1, r1, c2, r2] = match;
    boxes.push({
      minCol: Math.min(columnIndex(c1), columnIndex(c2 ?? c1)),
      maxCol: Math.max(columnIndex(c1), columnIndex(c2 ?? c1)),
      minRow: Math.min(Number(r1), Number(r2 ?? r1)),
      maxRow: Math.min(Math.max(Number(r1), Number(r2 ?? r1)), maxRowBound),
    });
  }
  return boxes;
}

export function ruleFormulas(ruleXml) {
  return [...ruleXml.matchAll(/<formula>([\s\S]*?)<\/formula>/g)].map((m) => decodeXmlOnce(m[1] ?? ""));
}

export function truthyResult(text) {
  if (text === "TRUE") return true;
  const num = Number(text);
  return Number.isFinite(num) && num !== 0;
}

export function compareCellIs(cellText, operator, targets) {
  const cellNum = Number(cellText);
  const targetNum = Number(targets[0]);
  const numeric =
    cellText.trim() !== "" && Number.isFinite(cellNum) && Number.isFinite(targetNum) && String(targets[0]).trim() !== "";
  const cmp = numeric
    ? (cellNum === targetNum ? 0 : cellNum < targetNum ? -1 : 1)
    : cellText.toLowerCase().localeCompare(String(targets[0] ?? "").toLowerCase());
  if (operator === "greaterThan") return numeric && cmp > 0;
  if (operator === "greaterThanOrEqual") return numeric && cmp >= 0;
  if (operator === "lessThan") return numeric && cmp < 0;
  if (operator === "lessThanOrEqual") return numeric && cmp <= 0;
  if (operator === "equal") return cmp === 0;
  if (operator === "notEqual") return cmp !== 0;
  if (operator === "between" || operator === "notBetween") {
    const low = Number(targets[0]);
    const high = Number(targets[1]);
    const inside =
      Number.isFinite(cellNum) && Number.isFinite(low) && Number.isFinite(high) &&
      cellNum >= Math.min(low, high) && cellNum <= Math.max(low, high);
    return operator === "between" ? inside : !inside;
  }
  return false;
}

export function textRuleHit(cellText, type, needle) {
  const value = cellText.toLowerCase();
  const target = String(needle ?? "").toLowerCase();
  if (type === "containsText") return target !== "" && value.includes(target);
  if (type === "notContainsText") return !value.includes(target);
  if (type === "beginsWith") return value.startsWith(target);
  if (type === "endsWith") return value.endsWith(target);
  if (type === "containsBlanks") return cellText.trim() === "";
  if (type === "notContainsBlanks") return cellText.trim() !== "";
  return false;
}

/** cellIs / expression / 文本类规则 → 逐格求值，输出命中列表 + dxf 样式。 */
function booleanRuleEntry(ruleXml, type, sqref, context) {
  const supported = new Set([
    "cellIs",
    "expression",
    "containsText",
    "notContainsText",
    "beginsWith",
    "endsWith",
    "containsBlanks",
    "notContainsBlanks",
  ]);
  if (!supported.has(type)) return null;
  const dxf = context.dxfs?.[Number(attr(ruleXml, "dxfId"))] ?? null;
  if (!dxf) return null;
  const { sheet, byName } = context;
  const boxes = parseSqrefBoxes(sqref, Math.max(sheet.maxRow, 1));
  if (boxes.length === 0) return null;
  const anchor = { row: boxes[0].minRow, col: boxes[0].minCol };
  const operator = attr(ruleXml, "operator");
  const needle = attr(ruleXml, "text");
  const formulas = ruleFormulas(ruleXml);
  const refs = [];
  let visited = 0;
  for (const box of boxes) {
    for (let row = box.minRow; row <= box.maxRow; row += 1) {
      for (let col = box.minCol; col <= box.maxCol; col += 1) {
        if ((visited += 1) > MAX_RULE_CELLS) return finishEntry(sqref, refs, dxf);
        const ref = `${columnLabel(col)}${row}`;
        const cellText = sheet.values.get(ref) ?? "";
        const dRow = row - anchor.row;
        const dCol = col - anchor.col;
        let hit = false;
        if (type === "expression") {
          const shifted = shiftFormulaRefs(formulas[0] ?? "", dRow, dCol);
          hit = truthyResult(evaluateSheetFormula(shifted, sheet, byName));
        } else if (type === "cellIs") {
          const targets = formulas.map((formula) => {
            const shifted = shiftFormulaRefs(formula, dRow, dCol);
            return evaluateSheetFormula(shifted, sheet, byName) || formula;
          });
          hit = compareCellIs(cellText, operator, targets);
        } else {
          hit = textRuleHit(cellText, type, needle);
        }
        if (hit) refs.push(ref);
      }
    }
  }
  return finishEntry(sqref, refs, dxf);
}

function finishEntry(sqref, refs, dxf) {
  if (refs.length === 0) return null;
  return { sqref, kind: "cell_style", color: null, colors: [], refs, dxf };
}
