/**
 * 浮动表格的定位（w:tblPr/w:tblpPr、w:tblOverlap）：属性照文件原值输出（长度是 twips，取整），没写的不输出；
 * 缺省值由版面层按 WPS 实测结算（见 src/features/office-docx/ui/docxPaginationFloat.ts）。
 */
import { attr, emptyNodeXml } from "./docx-xml.mjs";

/** tblpPr 的长度属性 → 输出字段。 */
const LENGTHS = Object.freeze({
  tblpX: "xTwips",
  tblpY: "yTwips",
  leftFromText: "leftFromTextTwips",
  rightFromText: "rightFromTextTwips",
  topFromText: "topFromTextTwips",
  bottomFromText: "bottomFromTextTwips",
});
/** tblpPr 的取值属性 → 输出字段。 */
const NAMES = Object.freeze({
  horzAnchor: "hAnchor",
  vertAnchor: "vAnchor",
  tblpXSpec: "xAlign",
  tblpYSpec: "yAlign",
});

/** tblPr（表格属性 XML）→ 浮动定位；不是浮动表格（没有 tblpPr）时 null。 */
export function parseTableFloat(tblPr) {
  const tag = emptyNodeXml(tblPr, "tblpPr");
  if (!tag) return null;
  const out = {};
  for (const [name, key] of Object.entries(LENGTHS)) {
    const raw = attr(tag, name);
    const value = raw ? Number(raw) : Number.NaN;
    if (Number.isFinite(value)) out[key] = Math.round(value);
  }
  for (const [name, key] of Object.entries(NAMES)) {
    const value = attr(tag, name);
    if (value) out[key] = value;
  }
  const overlap = attr(emptyNodeXml(tblPr, "tblOverlap"), "val");
  if (overlap) out.overlap = overlap;
  return out;
}
