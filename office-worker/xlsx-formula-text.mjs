/**
 * 部件 XML 里「公式文本」的统一改写入口：单元格 `<f>`、条件格式 `<formula>`、数据验证
 * `<formula1|2>`、x14 扩展 `<xm:f>`、表格计算列、图表 `<c:f>`、定义名称 `<definedName>`。
 * 插删行列、改名都经这里调用 xlsx-ref-shift.mjs，保证每类部件用同一份规则。
 */

import { translateFormula } from "./xlsx-ref-shift.mjs";
import { attr, decodeXmlOnce, escapeXml } from "./xlsx-xml.mjs";

/** 工作表部件里装公式的元素。 */
export const SHEET_FORMULA_TAGS = Object.freeze([
  "f",
  "formula",
  "formula1",
  "formula2",
  "xm:f",
  "calculatedColumnFormula",
  "totalsRowFormula",
]);
export const CHART_FORMULA_TAGS = Object.freeze(["c:f", "cx:f"]);

function escapeTag(tag) {
  return tag.replace(":", "\\:");
}

/**
 * 改写 `tags` 里每个元素的文本：`rewrite(text, openTag)` 返回新文本（未变就原样）。
 * 自闭合元素（共享公式从属格的 `<f t="shared" si="0"/>`）没有文本，不进回调。
 */
export function rewriteFormulaTexts(xml, tags, rewrite) {
  const names = tags.map(escapeTag).join("|");
  const re = new RegExp(`(<(${names})\\b[^>]*?(?<!/)>)([\\s\\S]*?)(</\\2>)`, "g");
  return String(xml).replace(re, (whole, open, _name, text, close) => {
    const decoded = decodeXmlOnce(text);
    const next = rewrite(decoded, open);
    return next === decoded ? whole : `${open}${escapeXml(next)}${close}`;
  });
}

/** `<definedName>` 的文本；回调的 openTag 带 localSheetId 时是局部名称，调用方据此定所属表。 */
export function rewriteDefinedNames(workbookXml, rewrite) {
  return rewriteFormulaTexts(workbookXml, ["definedName"], rewrite);
}

const SHARED_MASTER_RE = /<f\b(?=[^>]*\bt="shared")(?=[^>]*\bref=")[^>]*>([\s\S]*?)<\/f>/;
const SHARED_ANY_RE = /<f\b(?=[^>]*\bt="shared")[^>]*?(?:\/>|>[\s\S]*?<\/f>)/;

/**
 * 把一张表（行模型，见 xlsx-sheet-rows.mjs）里的共享公式全部展开成各格自己的公式：
 * 结构变化或整行搬动后，从属格相对主格的偏移不再成立，必须先展开再平移。
 */
export function materializeSharedFormulas(model) {
  const masters = new Map();
  for (const row of model.rows) {
    for (const cell of row.cells) {
      const m = cell.xml.match(SHARED_MASTER_RE);
      if (!m) continue;
      const open = m[0].match(/^<f\b[^>]*>/)[0];
      masters.set(attr(open, "si"), { text: decodeXmlOnce(m[1]), row: row.r, col: cell.col });
    }
  }
  if (masters.size === 0) return false;
  for (const row of model.rows) {
    for (const cell of row.cells) {
      const f = cell.xml.match(SHARED_ANY_RE)?.[0];
      if (!f) continue;
      const master = masters.get(attr(f, "si"));
      if (!master) continue;
      const text = translateFormula(master.text, row.r - master.row, cell.col - master.col);
      cell.xml = cell.xml.replace(f, () => `<f>${escapeXml(text)}</f>`);
    }
  }
  return true;
}
