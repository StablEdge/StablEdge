/**
 * 绝对位置制表符 w:ptab（页眉页脚模板常用：左写标题、居中页码、右写日期）。它不看段落的制表位，
 * 直接停在页边距之间（relativeTo="margin"）或缩进之间（"indent"）的左 / 中 / 右（WPS 实测 t_tdf166436）。
 * - 解析段落时 notePtabs 记下段内各 ptab，文本里按普通 \t 输出（docx-xml.mjs textOf）；
 * - 知道所在节的版心宽后 resolvePtabs 把它们换算成本段的制表位（位置从栏左沿量起，与前端
 *   linebreak/tabStops.ts 同一口径）。段里没有普通制表符时只留这些停靠点（普通制表位不会截走 ptab），
 *   混用时并进原有制表位。
 * - 只结算直接排在版心里的段落（正文、页眉页脚流）；表格单元格、图文框里的没有版心宽，保持原样。
 */
import { attr } from "./docx-xml.mjs";
import { resolveTabStops } from "./docx-layout-props.mjs";

const PTAB_RE = /<w:ptab\b[^>]*\/>/g;
const LEADERS = new Set(["dot", "hyphen", "underscore", "middleDot"]);
/** 段落块 → { ptabs, plainTab }；结算后删掉，同一块（多节共用的页眉页脚部件）只按第一节结算一次。 */
const notes = new WeakMap();

export function notePtabs(block, pXml) {
  const ptabs = [...String(pXml).matchAll(PTAB_RE)].map((m) => ({
    alignment: attr(m[0], "alignment") || "left",
    relativeTo: attr(m[0], "relativeTo") || "margin",
    leader: LEADERS.has(attr(m[0], "leader")) ? attr(m[0], "leader") : null,
  }));
  if (ptabs.length === 0) return;
  // 段落属性里的 w:tabs/w:tab 不算；`<w:tab\b` 不会匹配 `<w:tabs`。
  const plainTab = /<w:tab\b/.test(String(pXml).replace(/<w:pPr\b[\s\S]*?<\/w:pPr>/, ""));
  notes.set(block, { ptabs, plainTab });
}

function stopOf(ptab, widthTwips, style) {
  const indent = ptab.relativeTo === "indent";
  const from = indent ? (style.leftIndentTwips ?? 0) : 0;
  const to = widthTwips - (indent ? (style.rightIndentTwips ?? 0) : 0);
  const posTwips = ptab.alignment === "center" ? Math.round((from + to) / 2) : ptab.alignment === "right" ? to : from;
  return { kind: ptab.alignment, posTwips, leader: ptab.leader };
}

/** page：inspect 的 section.page（widthTwips / margin.leftTwips / margin.rightTwips）。原地改写段落 style.tabs。 */
export function resolvePtabs(blocks, page) {
  const margin = page?.margin ?? {};
  const widthTwips = (page?.widthTwips ?? 0) - (margin.leftTwips ?? 0) - (margin.rightTwips ?? 0);
  if (!(widthTwips > 0)) return;
  for (const block of blocks ?? []) {
    const note = notes.get(block);
    if (!note) continue;
    notes.delete(block);
    const stops = note.ptabs.map((ptab) => stopOf(ptab, widthTwips, block.style));
    block.style.tabs = resolveTabStops([...(note.plainTab ? (block.style.tabs ?? []) : []), ...stops]);
  }
}

/**
 * inspect 收尾：正文按各节（合并连续分节之前的 sections，blockCount 对应 blocks 顺序）结算；
 * 页眉页脚部件按第一个引用它的节结算（图文框里的块不算）。
 */
export function resolveDocumentPtabs(blocks, sections, parts) {
  let start = 0;
  for (const section of sections) {
    resolvePtabs(blocks.slice(start, start + section.blockCount), section.page);
    start += section.blockCount;
    for (const kind of ["header", "footer"]) {
      for (const index of Object.values(section.headerFooter?.[kind] ?? {})) {
        resolvePtabs(parts?.[index]?.blocks, section.page);
      }
    }
  }
}
