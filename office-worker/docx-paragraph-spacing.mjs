import { attr, boolProp } from "./docx-xml.mjs";

/**
 * 段距结算：段前 / 段后「自动」（w:spacing 的 beforeAutospacing / afterAutospacing）、按行数写的段距
 * （beforeLines / afterLines）、contextualSpacing、以及 doNotUseHTMLParagraphAutoSpacing 下的相邻段距。
 * 结果写回段落 style.marginTopTwips / marginBottomTwips：渲染层相邻段落的外边距取大的那个，
 * 所以这里只要给出每段生效的段前 / 段后，渲染层不用知道这些规则（页首加不加段前在渲染层，见 docxPagination.ts）。
 *
 * WPS 实测（样例 y33–y36：宋体 / 仿宋 × 10.5 / 16pt 与 Calibri 12pt；compat 15 / 不写、有无行网格）：
 * - 自动 = 固定 14pt；同时写的 before / after 数值不用；与字体、字号、行网格、compatibilityMode 无关。
 * - 按行数：行数大于 0 时用「行数 × 一行」，同时写的数值不用；一行 = 本节行网格的行距（docGrid 的 type 是
 *   lines / linesAndChars 时的 linePitch：15.6 / 18 / 20pt 各测一份），没有行网格时固定 12pt（linePitch 写多少都一样）。
 *   行数写 0 时用数值。
 * - 相邻两段之间 = 前段段后 + max(0, 后段段前 − 前段段后)，即两者里大的那个（显式数值同样）。
 * - 同一个编号（numId 相同，级别可以不同）的相邻列表项之间，自动段距是 0；换一个编号、显式数值都照常。
 * - 单元格第一段、文档第一段的自动段前是 0，单元格最后一段的自动段后是 0（显式数值照常）。
 * - contextualSpacing：相邻段是同一个样式时，本段朝向它的段前 / 段后不加；对方的照常。前段的段后这样被去掉时，
 *   后段段前仍按「减去前段原来的段后」算（前 10pt + 后 15pt → 5pt；两边都是自动 → 0）。
 * - settings 的 compat 里写了 doNotUseHTMLParagraphAutoSpacing：自动标记不起作用，用同时写的数值（没写就是 0）；
 *   相邻两段之间是「前段段后 + 后段段前」，不取大；contextualSpacing 去掉的那一侧按 0 算。
 * - 排在页首且保留段前的段落（分节后的第一段；非 15 模式下带段前分页的段，样例 y44 三份）：段前同样要先减去前一段的段后，
 *   即 max(0, 段前 − 前段段后)；前一段是不占行的空分节段时用它的段后。doNotUseHTMLParagraphAutoSpacing 时不减。
 *   结果与段前不同时写到 style.pageTopBeforeTwips，渲染层在这段排到页首并保留段前时用它。
 * 没测：文本框里的首末段（按正文处理）、表格前后的段落（按正文处理）、不对齐网格的段落按行数写段距（按网格行距处理）。
 */
export const AUTO_SPACING_TWIPS = 280;
/** 没有行网格时「一行」的段距。 */
export const SPACING_LINE_TWIPS = 240;

const NOTED_KEYS = ["beforeAutospacing", "afterAutospacing", "contextualSpacing", "beforeLines", "afterLines"];
const LINE_GRIDS = new Set(["lines", "linesAndChars"]);

/** 段落块 → { beforeAuto, afterAuto, beforeLines, afterLines, contextual, numId, styleId }。 */
const spacingInfo = new WeakMap();
/** 段落块 → 紧挨在它前面、inspect 没有输出的空分节段（不占行，但它的段后参与页首段前的结算）。 */
const sectionMarkBefore = new WeakMap();

export function noteSectionMarkBefore(block, mark) {
  sectionMarkBefore.set(block, mark);
}

/** w:spacing 上的 ST_OnOff 属性：没写 = undefined（继承），0 / false / off = 关。 */
export function onOffAttr(xml, name) {
  const value = attr(xml, name);
  if (!value) return undefined;
  return !(value === "0" || value === "false" || value === "off");
}

/**
 * parseParagraph 登记。layers：样式链各层的 parseParagraphStyle 结果（后层覆盖前层）；
 * numId：段落所属编号（0 = 取消编号，不算列表项）；styleId：段落样式（没写时是文档的默认段落样式）。
 */
export function noteParagraphSpacing(block, layers, { numId, styleId } = {}) {
  const flags = {};
  for (const layer of layers) {
    for (const key of NOTED_KEYS) {
      if (layer?.[key] !== undefined) flags[key] = layer[key];
    }
  }
  spacingInfo.set(block, {
    beforeAuto: flags.beforeAutospacing === true,
    afterAuto: flags.afterAutospacing === true,
    beforeLines: Number(flags.beforeLines) || 0,
    afterLines: Number(flags.afterLines) || 0,
    contextual: flags.contextualSpacing === true,
    numId: numId && String(numId) !== "0" ? String(numId) : null,
    styleId: styleId || "",
  });
}

const isParagraph = (block) => block?.kind === "paragraph";

/**
 * 一个容器里各段的名义段前 / 段后（自动、行数已换成数值；fixedSpacing 时自动标记不起作用）。非段落为 null。
 * where：body（正文）/ cell（单元格）/ box（文本框）；lineAt(index)：第 index 块所在节「一行」的 twips。
 */
function nominalSpacing(list, where, fixedSpacing, lineAt) {
  const infos = list.map((block) => (isParagraph(block) ? (spacingInfo.get(block) ?? {}) : null));
  const sameList = (a, b) => Boolean(infos[a]?.numId) && infos[a].numId === infos[b]?.numId;
  const leading = where !== "box";
  const trailing = where === "cell";
  return list.map((block, index) => {
    const info = infos[index];
    if (!info) return null;
    const byLines = (lines, twips) => (lines > 0 ? Math.round((lines * lineAt(index)) / 100) : twips);
    let before = byLines(info.beforeLines, block.style.marginTopTwips);
    let after = byLines(info.afterLines, block.style.marginBottomTwips);
    if (!fixedSpacing && info.beforeAuto) {
      before = (leading && index === 0) || sameList(index, index - 1) ? 0 : AUTO_SPACING_TWIPS;
    }
    if (!fixedSpacing && info.afterAuto) {
      after = (trailing && index === list.length - 1) || sameList(index, index + 1) ? 0 : AUTO_SPACING_TWIPS;
    }
    return { before, after, contextual: info.contextual === true, styleId: info.styleId ?? "" };
  });
}

/** a 带 contextualSpacing 且与相邻段 b 同样式：a 朝向 b 的段距不加。 */
const dropsToward = (a, b) => Boolean(a && b && a.contextual && a.styleId === b.styleId);

/** 空分节段的名义段后（它不在块列表里，单独算）。 */
function markAfter(mark, lineTwips, fixedSpacing) {
  const info = spacingInfo.get(mark) ?? {};
  if (!fixedSpacing && info.afterAuto) return AUTO_SPACING_TWIPS;
  if (info.afterLines > 0) return Math.round((info.afterLines * lineTwips) / 100);
  return mark.style?.marginBottomTwips ?? 0;
}

/** 一个容器（正文、单元格、文本框）里按文档顺序的块。 */
function resolveContainer(list, where, fixedSpacing, lineAt) {
  const nominal = nominalSpacing(list, where, fixedSpacing, lineAt);
  list.forEach((block, index) => {
    const cur = nominal[index];
    if (!cur) return;
    const prev = nominal[index - 1];
    const next = nominal[index + 1];
    let before = cur.before;
    if (where === "body" && !fixedSpacing && (before ?? 0) > 0) {
      const mark = sectionMarkBefore.get(block);
      const prevAfter = mark
        ? markAfter(mark, lineAt(Math.max(0, index - 1)), fixedSpacing)
        : dropsToward(prev, cur)
          ? 0
          : (prev?.after ?? 0);
      if (prevAfter > 0) block.style.pageTopBeforeTwips = Math.max(0, before - prevAfter);
    }
    if (dropsToward(cur, prev)) before = 0;
    else if (dropsToward(prev, cur) && !fixedSpacing) before = Math.max(0, (before ?? 0) - (prev.after ?? 0));
    let after = dropsToward(cur, next) ? 0 : cur.after;
    if (fixedSpacing && next && (after ?? 0) > 0) {
      // 渲染层取大：把后段生效的段前加进本段段后，两段之间就是两者之和；后段自己的段前不变（排在页首时照它加）。
      const nextBefore = dropsToward(next, cur) ? 0 : (next.before ?? 0);
      if (nextBefore > 0) after += nextBefore;
    }
    block.style.marginTopTwips = before;
    block.style.marginBottomTwips = after;
  });
}

function resolveBlocks(blocks, where, fixedSpacing, lineAt) {
  resolveContainer(blocks, where, fixedSpacing, lineAt);
  blocks.forEach((block, index) => {
    const inner = () => lineAt(index);
    if (isParagraph(block)) {
      for (const anchor of block.anchors ?? []) resolveBlocks(anchor.blocks ?? [], "box", fixedSpacing, inner);
    } else if (block?.kind === "table") {
      for (const row of block.rows) {
        for (const item of row.cells) resolveBlocks(item.blocks ?? item.paragraphs ?? [], "cell", fixedSpacing, inner);
      }
    }
  });
}

/** 各顶层块所在节「一行」的 twips（sections：inspect 的分节表，每节 { page, blockCount }）。 */
function sectionLines(blockCount, sections) {
  const lines = [];
  for (const section of sections ?? []) {
    const page = section?.page ?? {};
    const pitch = LINE_GRIDS.has(page.docGridType) ? Number(page.docGridLinePitchTwips) || 0 : 0;
    for (let i = 0; i < (section?.blockCount ?? 0); i += 1) lines.push(pitch || SPACING_LINE_TWIPS);
  }
  while (lines.length < blockCount) lines.push(lines.at(-1) ?? SPACING_LINE_TWIPS);
  return lines;
}

/**
 * inspect 收尾：blocks 是正文顶层块（原地改写段落 style 的段前 / 段后），settingsXml 是 word/settings.xml，
 * sections 是分节表（按行数写的段距要用各节的行网格）。
 */
export function resolveParagraphSpacing(blocks, settingsXml, sections) {
  const fixedSpacing = boolProp(String(settingsXml ?? ""), "doNotUseHTMLParagraphAutoSpacing") === true;
  const lines = sectionLines(blocks.length, sections);
  resolveBlocks(blocks, "body", fixedSpacing, (index) => lines[index] ?? SPACING_LINE_TWIPS);
}
