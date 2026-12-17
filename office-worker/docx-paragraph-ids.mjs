/**
 * 正文顶层段落的 w14:paraId（inspect 输出给前端发稳定 key，见 src/features/office-docx/model/docxIdentity.ts）。
 *
 * 只给「合法且在 document.xml 里只出现一次」的 paraId：1～8 位十六进制、小于 0x80000000（OOXML 的取值范围），
 * 规整成 8 位大写。没有、不合法或重复（复制粘贴出来的段落常带同一个 paraId）的段落不给，前端按位置发 key。
 * 线上 id（p<n>）不变；单元格、文本框、页眉页脚里的段落不给。只读，写入路径不用它，文件里不会多出任何东西。
 */
import { maskAlternateContent, scanBlocks } from "./docx-nested.mjs";

const PARA_ID_HEX_LENGTH = 8;
/** paraId 必须小于 0x80000000（ECMA-376 / MS-DOCX ST_LongHexNumber 的约束）。 */
const PARA_ID_LIMIT = 0x80000000;
const PARA_ID_RE = /^[0-9A-Fa-f]{1,8}$/;
const OPEN_TAG_RE = /^<w:p\b[^>]*>/;
const PARA_ID_ATTR_RE = /\sw14:paraId="([^"]*)"/;
const PARA_ID_ALL_RE = /<w:p\b[^>]*?\sw14:paraId="([^"]*)"/g;

/** 合法的 paraId 规整成 8 位大写；不合法返回 ""。 */
export function normalizeParaId(value) {
  const raw = String(value ?? "");
  if (!PARA_ID_RE.test(raw) || Number.parseInt(raw, 16) >= PARA_ID_LIMIT) return "";
  return raw.toUpperCase().padStart(PARA_ID_HEX_LENGTH, "0");
}

/** document.xml 里每个 paraId 出现的次数（含单元格、文本框里的段落；未选中的 AlternateContent 分支不算）。 */
function paraIdCounts(docXml) {
  const counts = new Map();
  for (const m of maskAlternateContent(docXml).matchAll(PARA_ID_ALL_RE)) {
    const id = normalizeParaId(m[1]);
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

/**
 * 正文顶层段落的 paraId，与 scanBlocks(docXml) 里 tag === "p" 的块一一对应、同序；
 * 没有、不合法或重复的为 null。
 */
export function bodyParaIds(docXml) {
  const counts = paraIdCounts(docXml);
  return scanBlocks(docXml)
    .filter((block) => block.tag === "p")
    .map((block) => {
      const id = normalizeParaId(block.xml.match(OPEN_TAG_RE)?.[0].match(PARA_ID_ATTR_RE)?.[1]);
      return id && counts.get(id) === 1 ? id : null;
    });
}
