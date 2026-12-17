import JSZip from "jszip";
import {
  DEFAULT_MARGIN_TWIPS,
  DEFAULT_PAGE_HEIGHT_TWIPS,
  DEFAULT_PAGE_WIDTH_TWIPS,
  DOCUMENT_RELS,
  DOCUMENT_XML,
  SETTINGS_XML,
  STYLES_XML,
  THEME_XML,
  TWIPS_PER_INCH,
} from "./docx-constants.mjs";
import {
  attr,
  currentProps,
  emptyNodeXml,
  pairedNodesXml,
  stripPropertyRevisions,
  toBuffer,
} from "./docx-xml.mjs";
import { parseTheme, parseThemeFonts, resolveColor, setThemeFonts, themeEastAsiaScript } from "./docx-theme.mjs";
import { parseStyles, runFontFields } from "./docx-styles.mjs";
import { documentFonts } from "./docx-font-usage.mjs";
import { systemFontMap } from "./docx-font-fallback.mjs";
import { installedFontFace } from "./docx-fonts.mjs";
import { parseNumbering } from "./docx-numbering.mjs";
import { parseParagraph } from "./docx-paragraph.mjs";
import { bodyParaIds } from "./docx-paragraph-ids.mjs";
import { parseTable } from "./docx-table.mjs";
import { createNestedParser } from "./docx-blocks.mjs";
import { maskAlternateContent, scanBlocks } from "./docx-nested.mjs";
import { parseDocumentImages } from "./docx-images.mjs";
import { createReviewContext } from "./docx-review.mjs";
import { reviewPartPaths } from "./docx-parts.mjs";
import { parseLayoutSettings } from "./docx-layout-props.mjs";
import { enforcedProtection } from "./docx-protection.mjs";
import { resolveParagraphBorders } from "./docx-paragraph-borders.mjs";
import { parseHeaderFooters } from "./docx-header-footer.mjs";
import { resolveDocumentPtabs } from "./docx-ptab.mjs";
import { noteSectionMarkBefore, resolveParagraphSpacing } from "./docx-paragraph-spacing.mjs";
import { hasFootnoteReference, mergeContinuousSections } from "./docx-sections.mjs";
import { markStyleRefTargets, styleRefResolver } from "./docx-style-refs.mjs";

// 由单个 sectPr（节属性）构造页面配置。pgSz 的 w/h 在横向时已是交换后的值，
// 故无需单独读 orient——直接用 w/h 即可得到横页尺寸。
function pageFromSectPr(sectPr, backgroundColor, styles) {
  const pgSz = sectPr.match(/<w:pgSz\b[^>]*\/>/)?.[0] ?? "";
  const pgMar = sectPr.match(/<w:pgMar\b[^>]*\/>/)?.[0] ?? "";
  const docGrid = sectPr.match(/<w:docGrid\b[^>]*\/>/)?.[0] ?? "";
  const charSpace = attr(docGrid, "charSpace");
  return {
    widthTwips: Number(attr(pgSz, "w")) || DEFAULT_PAGE_WIDTH_TWIPS,
    heightTwips: Number(attr(pgSz, "h")) || DEFAULT_PAGE_HEIGHT_TWIPS,
    margin: {
      // 上 / 下边距写成负数 = 正文区固定在这个距离（页眉页脚不挤占，y47_hf_negative）：边距取绝对值。
      topTwips: Math.abs(Number(attr(pgMar, "top"))) || DEFAULT_MARGIN_TWIPS,
      rightTwips: Number(attr(pgMar, "right")) || DEFAULT_MARGIN_TWIPS,
      bottomTwips: Math.abs(Number(attr(pgMar, "bottom"))) || DEFAULT_MARGIN_TWIPS,
      leftTwips: Number(attr(pgMar, "left")) || DEFAULT_MARGIN_TWIPS,
    },
    backgroundColor,
    defaultFontFamily: runFontFields(styles.defaultRun).fontFamily ?? null,
    defaultSizeHalfPt: styles.defaultRun.sizeHalfPt ?? null,
    defaultLineTwips: styles.defaultParagraph.lineTwips ?? null,
    defaultLineRule: styles.defaultParagraph.lineRule ?? null,
    docGridLinePitchTwips: Number(attr(docGrid, "linePitch")) || null,
    // w:docGrid/@w:type：缺省(default)=无网格，仅 lines/linesAndChars 才把行对齐到网格。
    docGridType: attr(docGrid, "type") || null,
    // w:docGrid/@w:charSpace：字符网格每字增量（1/4096 磅），只在 linesAndChars / snapToChars 时起作用。
    // 只在写了 charSpace 时输出（可选字段，老文档模型不变）。
    ...(charSpace ? { docGridCharSpace: Number(charSpace) || 0 } : {}),
  };
}

function backgroundColorOf(docXml, theme) {
  return resolveColor(emptyNodeXml(docXml, "background"), theme) || "FFFFFF";
}

/**
 * 文档里全部成对 sectPr 的当前属性：按嵌套配对取整个元素，再去掉 w:sectPrChange（修订前的旧节属性），
 * 否则非贪婪匹配会截在旧 sectPr 的闭合处，把旧页边距 / 网格当成当前值。自闭合 `<w:sectPr/>` 不计（与改动前一致）。
 */
function currentSectPrs(xml) {
  return pairedNodesXml(xml, "sectPr").map((node) => stripPropertyRevisions(node.xml));
}

function parseSection(docXml, theme, styles) {
  const sectPr = currentSectPrs(docXml)[0] ?? "";
  return { page: pageFromSectPr(sectPr, backgroundColorOf(docXml, theme), styles) };
}

export async function inspectDocx(params) {
  // 系统字体映射要起子进程读注册表（进程内只读一次）：尽早发起，与解析并行。
  void systemFontMap();
  const zip = await JSZip.loadAsync(toBuffer(params.docx_base64));
  const docXml = await zip.file(DOCUMENT_XML)?.async("string");
  if (!docXml) throw new Error("DOCX document.xml not found");
  const relsXml = (await zip.file(DOCUMENT_RELS)?.async("string")) ?? "";
  const themeXml = (await zip.file(THEME_XML)?.async("string")) ?? "";
  const stylesXml = (await zip.file(STYLES_XML)?.async("string")) ?? "";
  const numberingXml = (await zip.file("word/numbering.xml")?.async("string")) ?? "";
  const settingsXml = (await zip.file(SETTINGS_XML)?.async("string")) ?? "";
  const theme = parseTheme(themeXml);
  setThemeFonts(parseThemeFonts(themeXml, themeEastAsiaScript(settingsXml), (name) => Boolean(installedFontFace(name))));
  const styles = parseStyles(stylesXml, theme);
  const numbering = parseNumbering(numberingXml);
  const numberingCounters = new Map();
  const cellNumberingCounters = new Map();
  const review = createReviewContext(docXml);
  // 正文的页码域也标到 run 上：WPS 导出时正文里的 PAGE / NUMPAGES / SECTIONPAGES 同样按所在页重算。
  const fieldFeatures = { pageFields: true, styleRefId: styleRefResolver(stylesXml) };
  const nested = createNestedParser(styles, theme, numbering, cellNumberingCounters, fieldFeatures);
  const blocks = [];
  let tableIndex = 0;
  let paragraphIndex = 0;
  // 正文段落的 w14:paraId（合法且唯一才有，docx-paragraph-ids.mjs），与下面扫描出的段落同序。
  const paraIds = bodyParaIds(docXml);
  // 分节：段落 pPr 内嵌的 sectPr 标记“本节到此段为止”，文末 body 级 sectPr 为最后一节。
  const background = backgroundColorOf(docXml, theme);
  const sections = [];
  const sectPrs = [];
  // 各节正文里有没有脚注引用（有脚注的节后面的连续分节另起一页，见 docx-sections.mjs）。
  const sectionFootnotes = [];
  let sectionXmlStart = 0;
  let sectionStart = 0;
  let sectionMark = null;
  for (const match of scanBlocks(docXml)) {
    if (match.tag === "tbl") {
      sectionMark = null;
      const opts = { absStart: match.index, review, numbering, cellNumberingCounters, nested };
      blocks.push(parseTable(match.xml, tableIndex, styles, theme, opts));
      tableIndex += 1;
    } else {
      const opts = { absStart: match.index, review, nested, paraId: paraIds[paragraphIndex] };
      const paragraph = parseParagraph(match.xml, paragraphIndex, styles, theme, numbering, numberingCounters, opts);
      paragraphIndex += 1;
      const embeddedSectPr = currentSectPrs(currentProps(match.xml, "pPr"))[0];
      // 分节符空段（只有段落标记、内嵌 sectPr）：前面有本节的块时不占高度（接在上一段行尾，渲染它会在节尾多出
      // 一个空行、可能把最后一行挤到幻影页），不输出；是本节第一个块时照常占一行（WPS 实测 y49），照常输出。
      const kept = !embeddedSectPr || Boolean(paragraph.text) || blocks.length === sectionStart;
      if (kept) blocks.push(paragraph);
      // 没输出的空分节段：它的段后仍参与下一段排在页首时段前的结算（docx-paragraph-spacing.mjs）。
      if (kept && sectionMark) noteSectionMarkBefore(paragraph, sectionMark);
      sectionMark = kept ? null : paragraph;
      if (embeddedSectPr) {
        sectPrs.push(embeddedSectPr);
        const sectionXmlEnd = match.index + match.xml.length;
        sectionFootnotes.push(hasFootnoteReference(docXml.slice(sectionXmlStart, sectionXmlEnd)));
        sectionXmlStart = sectionXmlEnd;
        sections.push({
          page: pageFromSectPr(embeddedSectPr, background, styles),
          blockCount: blocks.length - sectionStart,
        });
        sectionStart = blocks.length;
      }
    }
  }
  // 最后一节：文末 body 级 sectPr（document.xml 中最后一个 sectPr）。
  const bodySectPr = currentSectPrs(docXml).at(-1) ?? "";
  if (blocks.length > sectionStart || sections.length === 0) {
    sectPrs.push(bodySectPr);
    sections.push({
      page: pageFromSectPr(bodySectPr, background, styles),
      blockCount: blocks.length - sectionStart,
    });
  }
  // 正文引用的图片部件（未选中的 AlternateContent 分支不算）；版式位置在 run.images / 段落 anchors 里。
  const images = await parseDocumentImages(zip, relsXml, maskAlternateContent(docXml));
  const layoutSettings = parseLayoutSettings(settingsXml);
  // 强制执行中的编辑保护（与保存兜底同一份解析）：编辑器据此只读 / 只放开批注或修订。
  const protectionEdit = enforcedProtection(settingsXml);
  // 段前 / 段后「自动」、按行数写的段距按相邻段和所在节结算成具体数值（原地改写段落 style）。
  resolveParagraphSpacing(blocks, settingsXml, sections);
  // 段落边框：按相邻段合并成组，写成每段要画的线（style.borders）。
  resolveParagraphBorders(blocks);
  // 页眉 / 页脚（只为版面：比页边距高时挤占正文区）；文档没有时 sections 与输出都不变。
  // 部件另用一个带 pageFields 的解析器（页码域标到 run 上），编号计数器仍与正文的嵌套内容共用（与改动前一致）。
  const partParser = createNestedParser(styles, theme, numbering, cellNumberingCounters, fieldFeatures);
  const headerFooter = await parseHeaderFooters({ zip, relsXml, sectPrs, settingsXml, nested: partParser });
  headerFooter?.sections.forEach((entry, index) => (sections[index].headerFooter = entry));
  // 绝对位置制表符按所在节的版心宽换算成制表位（合并连续分节之前，节与块还是一一对应的）。
  resolveDocumentPtabs(blocks, sections, headerFooter?.parts);
  // 页面设置相同的连续分节并进上一节（接着排，不另起一页）。
  const flowSections = mergeContinuousSections(sections, sectPrs, sectionFootnotes);
  const frameBlocks = (part) => (part.frames ?? []).flatMap((frame) => frame.blocks);
  const headerFooterBlocks = headerFooter?.parts.flatMap((part) => [...part.blocks, ...frameBlocks(part)]) ?? [];
  // 页眉 / 页脚的 STYLEREF 引用了哪些样式：正文里这些样式的段落输出 style.styleId。
  markStyleRefTargets(blocks, headerFooterBlocks);
  return {
    ...parseSection(docXml, theme, styles),
    blocks,
    images,
    sections: flowSections,
    ...(headerFooter
      ? { headerFooter: { parts: headerFooter.parts, ...(headerFooter.evenAndOdd ? { evenAndOdd: true } : {}) } }
      : {}),
    twipsPerInch: TWIPS_PER_INCH,
    // 文档级断行设置（settings.xml 的兼容模式 / 标点挤压 / 默认制表位）；都没写时不输出。
    ...(layoutSettings ? { layoutSettings } : {}),
    // w:documentProtection 的 w:edit；没有保护或未强制执行时不输出。
    ...(protectionEdit ? { protection: { edit: protectionEdit } } : {}),
    // 文档用到的字体的真实度量（来自系统字体文件），前端据此按 Word/WPS 的 GDI 规则计算行高；
    // 缺字体按回退栈第一个已安装字体的度量下发，fontFallbacks 给渲染层组 CSS 字体栈（见 docx-font-usage.mjs）。
    ...(await documentFonts([...blocks, ...headerFooterBlocks], styles, zip, relsXml)),
    // 批注 / 修订 / 作者：只在文档里有时才出现（见 docx-review.mjs）。
    ...review.finish(await readReviewParts(zip, relsXml)),
  };
}

/** 批注部件路径按 document.xml.rels 解析；没有对应关系时是 Word 的默认路径（word/comments.xml 等）。 */
async function readReviewParts(zip, relsXml) {
  const paths = reviewPartPaths(relsXml);
  const read = async (path) => (await zip.file(path)?.async("string")) ?? "";
  return {
    commentsXml: await read(paths.comments),
    extendedXml: await read(paths.commentsExtended),
    idsXml: await read(paths.commentsIds),
    peopleXml: await read(paths.people),
  };
}
