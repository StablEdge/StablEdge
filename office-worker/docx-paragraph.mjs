import { currentProps, hasPageBreak, mergeStyle, nodeXml } from "./docx-xml.mjs";
import { parseParagraphStyle, parseRunStyle } from "./docx-theme.mjs";
import { finalParagraphStyle, finalRunStyle, styleIdFrom } from "./docx-styles.mjs";
import { nextNumberingText, numberingRefFrom } from "./docx-numbering.mjs";
import { reviewParagraph } from "./docx-review-paragraph.mjs";
import { nestedViews } from "./docx-nested.mjs";
import { paragraphObjects } from "./docx-anchors.mjs";
import { noteParagraphBorders } from "./docx-paragraph-borders.mjs";
import { noteParagraphSpacing } from "./docx-paragraph-spacing.mjs";
import { pageFieldRuns } from "./docx-page-fields.mjs";
import { noteParagraphStyleId, resolveStyleRefField } from "./docx-style-refs.mjs";
import { notePtabs } from "./docx-ptab.mjs";
import { parseRuby, rubyRunProps, runMatchesOf } from "./docx-ruby.mjs";

/** 内嵌图片（wp:inline / 非绝对定位的 VML 图片）：不换行的行内元素，尺寸按 extent / VML style。 */
function isInlineImage(object) {
  return object.kind === "image" && object.wrap === "inline" && Boolean(object.imageRelId);
}

/** 落在 run [start, end) 里的内嵌图片（偏移是段落内偏移）。 */
function runImages(objects, start, end) {
  return objects
    .filter((object) => isInlineImage(object) && object.start >= start && object.start < end)
    .map((object) => ({
      relationshipId: object.imageRelId,
      widthEmu: object.widthEmu,
      heightEmu: object.heightEmu,
    }));
}

/**
 * 段落里的锚定对象：文本框（版式描述 + 内容块，opts.nested 解析，id `<段落 id>-a<k>-p<n>`）与浮动图片
 * （relationshipId 指向 inspect images）。内嵌图片在 run.images 里。没有时返回空数组。
 */
function paragraphAnchors(objects, pXml, id, opts) {
  const anchors = [];
  for (const object of objects) {
    const image = object.kind === "image" && object.wrap !== "inline" && object.imageRelId;
    // 艺术字（VML 文字水印）：形状里只有一行字，按 wordArt 画；直线按 geometry 画；其余形状仍不输出。
    const wordArt = object.kind === "shape" && object.wrap !== "inline" && object.wordArt;
    const line = object.kind === "shape" && object.wrap !== "inline" && object.geometry === "line";
    if (object.kind !== "textBox" && !image && !wordArt && !line) continue;
    const anchorId = `${id}-a${anchors.length}`;
    const multi = object.textBoxes.length > 1;
    const blocks = object.textBoxes.flatMap(
      (range, boxIndex) =>
        opts.nested?.parseBlocks(pXml.slice(range.start, range.end), {
          idPrefix: multi ? `${anchorId}-b${boxIndex}-` : `${anchorId}-`,
          absStart: (opts.absStart ?? 0) + range.start,
        }) ?? [],
    );
    anchors.push({
      id: anchorId,
      kind: object.kind,
      wrap: object.wrap,
      behindDoc: object.behindDoc,
      widthEmu: object.widthEmu,
      heightEmu: object.heightEmu,
      horizontal: object.horizontal,
      vertical: object.vertical,
      insetsEmu: image ? null : object.insetsEmu,
      fillColor: image ? null : object.fillColor,
      lineColor: image ? null : object.lineColor,
      lineWidthEmu: image ? null : object.lineWidthEmu,
      distEmu: object.distEmu,
      ...(object.noWrap ? { noWrap: true } : {}),
      ...(object.autoFit ? { autoFit: true } : {}),
      ...(object.rotationDeg ? { rotationDeg: object.rotationDeg } : {}),
      ...(!image && object.fillOpacity !== undefined ? { fillOpacity: object.fillOpacity } : {}),
      ...(wordArt ? { wordArt } : {}),
      ...(line ? { geometry: "line", ...(object.flipH ? { flipH: true } : {}), ...(object.flipV ? { flipV: true } : {}) } : {}),
      ...(image && object.imageAdjust ? { imageAdjust: object.imageAdjust } : {}),
      blocks,
      ...(image ? { relationshipId: object.imageRelId } : {}),
    });
  }
  return anchors;
}

/**
 * review：{ text, extra }——text 为最终版文字（见 docx-review.mjs 的文本口径），extra 为可选的批注修订字段。
 * 注音 run（docx-ruby.mjs）：格式是外层 run 的 rPr 再叠被注字 run 的 rPr，注音字从原始串 rawRunXml 里读。
 */
function parseRun(runXml, rawRunXml, runIndex, inheritedRunStyle, styles, theme, review) {
  const rubyProps = rubyRunProps(runXml);
  const styleXml = rubyProps ? rubyProps.outer : currentProps(runXml, "rPr");
  const runStyleId = styleIdFrom(styleXml, "rStyle") || (rubyProps ? styleIdFrom(rubyProps.base, "rStyle") : "");
  const namedRunStyle = runStyleId ? styles.resolve(runStyleId).run : {};
  const layers = [inheritedRunStyle, namedRunStyle, parseRunStyle(styleXml, theme)];
  if (rubyProps) layers.push(parseRunStyle(rubyProps.base, theme));
  const ruby = rubyProps ? parseRuby(rawRunXml, inheritedRunStyle, styles, theme) : null;
  return {
    id: `r${runIndex}`,
    text: review.text,
    style: finalRunStyle(...layers),
    ...review.extra,
    ...(ruby ? { ruby } : {}),
  };
}

/**
 * opts（都可省）：id 段落 id（缺省 p<blockIndex>）、paraId 正文顶层段落合法且唯一的 w14:paraId
 * （docx-paragraph-ids.mjs；有才输出 block.paraId）、blockId 所属顶层块 id、absStart 段落在 document.xml 里的偏移、
 * review 批注修订上下文（docx-review.mjs）、runBase / paragraphBase 单元格段落继承的表格样式、
 * nested 嵌套内容解析器（docx-blocks.mjs；缺省时文本框没有内容块）；它带 pageFields 时（inspect 的正文与页眉 / 页脚部件）
 * 页码域的结果 run 加 field（docx-page-fields.mjs），run 的 text 不变。
 * 段落自身的 run 与文字口径在遮蔽视图上取（文本框内容、未选中的 AlternateContent 分支不算），
 * 与写入路径 docx-run-text.mjs paragraphUnits 同口径。
 */
export function parseParagraph(rawXml, blockIndex, styles, theme, numbering, numberingCounters, opts = {}) {
  const id = opts.id ?? `p${blockIndex}`;
  const views = nestedViews(rawXml);
  const pXml = views.masked;
  const pPr = currentProps(pXml, "pPr");
  const paragraphStyleId = styleIdFrom(pPr, "pStyle");
  const namedStyle = paragraphStyleId ? styles.resolve(paragraphStyleId) : { run: {}, paragraph: {} };
  const styleLayers = [styles.defaultParagraph, opts.paragraphBase, namedStyle.paragraph, parseParagraphStyle(pPr, theme)];
  const paragraphStyle = finalParagraphStyle(...styleLayers);
  const inheritedRunStyle = mergeStyle(styles.defaultRun, opts.runBase, namedStyle.run);
  const runMatches = runMatchesOf(pXml);
  const where = { id, blockId: opts.blockId ?? id, absStart: opts.absStart ?? 0 };
  const review = reviewParagraph(pXml, runMatches, where, opts.review ?? null);
  const objects = paragraphObjects(views.alternate, theme);
  const fields = opts.nested?.pageFields ? pageFieldRuns(pXml, runMatches) : null;
  let runs = runMatches.map((m, index) => {
    const raw = rawXml.slice(m.index, m.index + m[0].length);
    const run = parseRun(m[0], raw, index, inheritedRunStyle, styles, theme, review.runs[index]);
    const images = objects.length ? runImages(objects, m.index, m.index + m[0].length) : [];
    if (images.length) run.images = images;
    const field = fields?.[index] ? resolveStyleRefField(fields[index], opts.nested.styleRefId) : null;
    if (field) run.field = field;
    return run;
  });
  if (runs.length === 0) {
    // 空段落没有正文 run：用段落标记(paragraph mark)的 w:pPr/w:rPr 合成一个空 run，
    // 让空行沿用标记的字号/字体来决定行高，与 Word/WPS 一致（否则会退回默认字号）。
    runs = [
      {
        id: "r0",
        text: "",
        style: finalRunStyle(inheritedRunStyle, parseRunStyle(nodeXml(pPr, "rPr"), theme)),
      },
    ];
  }
  const numberingRef = numberingRefFrom(pPr, paragraphStyleId, numbering);
  const numberingText = nextNumberingText(numberingRef, numbering, numberingCounters);
  // 显式分页符（w:br type="page"）是行内符号：符号之前的内容（哪怕是空行）留在当前页，
  // 之后的内容另起一页。经 Word/WPS 实测：只含分页符的空段落自身占当前页一行，
  // 下一段才从新页顶开始 → 应表达为 pageBreakAfter 而非 pageBreakBefore。
  // 仅当分页符出现在本段文本之前且本段还有文本时，才是“本段另起一页”。
  if (hasPageBreak(pXml)) {
    const brPos = pXml.search(/<w:br\b[^>]*\bw:type="page"[^>]*\/>/);
    const firstTextPos = pXml.search(/<w:t[\s>]/);
    if (firstTextPos !== -1 && brPos < firstTextPos) {
      // 分页符前的空行留在当前页：本段排到页首时它独占一页（leadingPageBreak，见 docxPagination）。
      paragraphStyle.pageBreakBefore = true;
      paragraphStyle.leadingPageBreak = true;
    } else paragraphStyle.pageBreakAfter = true;
  }
  const anchors = paragraphAnchors(objects, rawXml, id, opts);
  const block = {
    kind: "paragraph",
    id,
    text: runs.map((run) => run.text).join(""),
    runs,
    numberingText,
    numbering_text: numberingText,
    style: paragraphStyle,
    ...(opts.paraId ? { paraId: opts.paraId } : {}),
    ...review.fields,
    ...(anchors.length ? { anchors } : {}),
  };
  // 段前 / 段后「自动」、contextualSpacing 与所属编号 / 样式：inspect 收尾时按相邻段结算（docx-paragraph-spacing.mjs）。
  noteParagraphSpacing(block, styleLayers, {
    numId: numberingRef?.numId,
    styleId: paragraphStyleId || styles.defaultParagraphStyleId,
  });
  noteParagraphStyleId(block, paragraphStyleId || styles.defaultParagraphStyleId);
  // 段落边框：同样留到 inspect 收尾按相邻段结算（docx-paragraph-borders.mjs）。
  noteParagraphBorders(block, styleLayers);
  // 绝对位置制表符：知道所在节的版心宽后换算成制表位（docx-ptab.mjs）。
  notePtabs(block, pXml);
  return block;
}
