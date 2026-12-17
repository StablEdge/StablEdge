/**
 * 分节怎么接（WPS 实测 y49）：
 * - 连续分节（w:type=continuous）接在上一节后面排，不另起一页。这里只处理版心相同的情形：
 *   纸张、四边页边距、行 / 字符网格都一样时，把它并进上一节（同一条正文流）。
 *   版心不同的连续分节（中途换页边距 / 网格）还做不到，照旧另起一页。
 *   分栏数不比：分栏本来就没做（一律按单栏排），另不另起一页与分栏数无关。
 * - 上一节的正文里有脚注时，连续分节也另起一页（脚注排在页底，那一页到此为止；y49_sm_cont_fn 两份）。
 *   只测了「上一节有脚注引用」这一种写法；上一节跨页、脚注不在最后一页时是否还另起一页没测，尾注也没测。
 * - 并掉的节：页眉页脚、页码起始沿用这一组第一节的（连续分节所在的那一页本来就用起始节的页眉页脚；
 *   之后各页该换成新节的，这里没做——只有两节页眉页脚高度不同、且高过页边距时版面才有差别）。
 * - 分节符空段（只有段落标记、pPr 里带 sectPr 的段落）：前面有同一节的段落时不占高度（接在上一段的行尾），
 *   是本节第一个块时照常占一行（见 docx-inspect 的取舍）。
 */
import { attr, emptyNodeXml } from "./docx-xml.mjs";

const GRID_TYPES = new Set(["lines", "linesAndChars", "snapToChars"]);

/** 一节的版心：相同才能接着排在同一页。 */
function frameKey(sectPr) {
  const pgSz = emptyNodeXml(sectPr, "pgSz");
  const pgMar = emptyNodeXml(sectPr, "pgMar");
  const docGrid = emptyNodeXml(sectPr, "docGrid");
  const gridType = attr(docGrid, "type");
  const grid = GRID_TYPES.has(gridType)
    ? [gridType, attr(docGrid, "linePitch") || "", attr(docGrid, "charSpace") || ""]
    : [];
  return [
    attr(pgSz, "w") || "",
    attr(pgSz, "h") || "",
    ...["top", "right", "bottom", "left", "gutter"].map((side) => attr(pgMar, side) || ""),
    ...grid,
  ].join("|");
}

function isContinuous(sectPr) {
  return attr(emptyNodeXml(sectPr, "type"), "val") === "continuous";
}

export function hasFootnoteReference(xml) {
  return /<w:footnoteReference\b/.test(xml);
}

/**
 * sections：inspect 的分节表（每节 { page, blockCount, headerFooter? }），sectPrs：与之对应的 sectPr 原文，
 * footnotes：各节正文里有没有脚注引用。
 * 返回并掉「版心相同、上一节没有脚注的连续分节」后的分节表（没有可并的时原样返回）。
 */
export function mergeContinuousSections(sections, sectPrs, footnotes = []) {
  const merged = [];
  sections.forEach((section, index) => {
    const prev = merged.at(-1);
    const joins =
      prev &&
      isContinuous(sectPrs[index]) &&
      !footnotes[index - 1] &&
      frameKey(sectPrs[index]) === frameKey(sectPrs[index - 1]);
    if (joins) prev.blockCount += section.blockCount;
    else merged.push({ ...section });
  });
  return merged.length === sections.length ? sections : merged;
}
