/**
 * Word 段落文本按 run 改写：只改变化区间所在的 run，其余 run（加粗、颜色、超链接等）
 * 的 w:rPr 与起始标签原样保留。run 的文本口径与 inspect 一致：最终版视图（docx-review-scan.mjs），
 * w:del / w:moveFrom 里的 run 没有文本贡献、不可编辑，永远不动。
 *
 * 不可编辑的 run（图片、对象、域代码 / 域结果、符号、分页符等）：没有文本贡献的永远不动；
 * 有文本贡献且被改动区间压到时，只去掉其中的文本元素，非文本子元素留在原处。
 */
import { escapeText } from "./ooxml-scan.mjs";
import { balancedNodeXml, stripPropertyRevisions } from "./docx-xml.mjs";
import { finalRunText, removedRunTester } from "./docx-review-scan.mjs";
import { maskNested } from "./docx-nested.mjs";
import { applyEdits, planParagraphText } from "./run-text-diff.mjs";
import { hasRuby, runMatchesOf } from "./docx-ruby.mjs";

const RUN_OPEN_RE = /^<w:r(?:\s[^>]*)?>/;
const CHILD_TAG_RE = /<(w:[A-Za-z]+)\b[^>]*?(\/?)>/g;
const TEXT_CHILD_RE = /<w:t(?:\s[^>]*)?>[\s\S]*?<\/w:t>|<w:t\b[^>]*\/>|<w:p?tab\b[^>]*\/>|<w:br\b[^>]*\/>|<w:cr\b[^>]*\/>/g;
const FIELD_BEGIN_RE = /<w:fldChar\b[^>]*w:fldCharType="begin"/;
const FIELD_END_RE = /<w:fldChar\b[^>]*w:fldCharType="end"/;
const SIMPLE_FIELD_RE = /<w:fldSimple\b[^>]*>[\s\S]*?<\/w:fldSimple>/g;
const PAGE_OR_COLUMN_BR_RE = /<w:br\b[^>]*w:type="(?:page|column)"/;
/** 纯文本 run 允许出现的子元素：只有这些时才能按文本重建。 */
const EDITABLE_CHILDREN = new Set(["w:rPr", "w:t", "w:tab", "w:br", "w:cr", "w:lastRenderedPageBreak"]);
/** 段落标记 rPr（CT_ParaRPr）里只属于修订、不能搬进 run rPr 的子元素。 */
const PARA_MARK_ONLY_RE = /<w:(ins|del|moveFrom|moveTo)\b[^>]*\/>|<w:(ins|del|moveFrom|moveTo|rPrChange)\b[^>]*>[\s\S]*?<\/w:\2>/g;
const TAB = "\t";
const LINE_BREAK = "\n";
const TOKEN_RE = /\t|\n|[^\t\n]+/g;

/** run 的 w:rPr 整个元素：按嵌套配对，w:rPrChange 里那层旧 w:rPr 不会截断它。 */
function runProps(runXml) {
  return balancedNodeXml(runXml, "rPr");
}

function runBody(runXml) {
  const body = runXml.replace(RUN_OPEN_RE, "").replace(/<\/w:r>$/, "");
  const rPr = runProps(body);
  return rPr ? body.replace(rPr, "") : body;
}

function isPlainTextRun(runXml) {
  if (PAGE_OR_COLUMN_BR_RE.test(runXml)) return false;
  for (const match of runBody(runXml).matchAll(CHILD_TAG_RE)) {
    if (!EDITABLE_CHILDREN.has(match[1])) return false;
  }
  return true;
}

/** 注音 run 的 rPr 在遮蔽串上取：外层没写 rPr 时不会取到 w:rt 里注音字的小字号。 */
function runTemplate(runXml, maskedXml = runXml) {
  const propsSource = hasRuby(runXml) ? maskedXml : runXml;
  return { open: runXml.match(RUN_OPEN_RE)?.[0] ?? "<w:r>", rPr: runProps(propsSource) };
}

function simpleFieldRanges(pXml) {
  return [...pXml.matchAll(SIMPLE_FIELD_RE)].map((m) => [m.index, m.index + m[0].length]);
}

/**
 * 段落里全部 w:r（含超链接、域内的），带可编辑标记；复杂域 begin…end 之间整段不可编辑。
 * 修订模式写入（docx-run-units.mjs）复用同一份判定，保证两条写入路径与 inspect 读到的文本一致。
 * 文本框内容、注音字（w:rt）与未选中的 AlternateContent 分支先遮蔽（docx-nested.mjs，与 inspect 同口径）；
 * 注音 run 按嵌套配对整个算一个单元（docx-ruby.mjs runMatchesOf），不可编辑；
 * 文字与可编辑判定在遮蔽串上取，unit.xml / tpl 是原串切片（改写时文本框原样保留）。
 */
export function paragraphUnits(rawXml) {
  const pXml = maskNested(rawXml);
  const simple = simpleFieldRanges(pXml);
  const isRemoved = removedRunTester(pXml);
  let fieldDepth = 0;
  return runMatchesOf(pXml).map((m) => {
    const masked = m[0];
    const start = m.index;
    const xml = rawXml.slice(start, start + masked.length);
    if (FIELD_BEGIN_RE.test(masked)) fieldDepth += 1;
    const inField = fieldDepth > 0 || simple.some(([s, e]) => start >= s && start < e);
    if (FIELD_END_RE.test(masked)) fieldDepth = Math.max(0, fieldDepth - 1);
    const removed = isRemoved(start);
    return {
      start,
      end: start + xml.length,
      xml,
      text: finalRunText(masked, removed),
      editable: !removed && !inField && isPlainTextRun(masked),
      tpl: runTemplate(xml, masked),
    };
  });
}

function renderContent(text) {
  return (text.match(TOKEN_RE) ?? [])
    .map((token) => {
      if (token === TAB) return "<w:tab/>";
      if (token === LINE_BREAK) return "<w:br/>";
      return `<w:t xml:space="preserve">${escapeText(token)}</w:t>`;
    })
    .join("");
}

function renderRun(tpl, text) {
  return `${tpl.open}${tpl.rPr}${renderContent(text)}</w:r>`;
}

/**
 * 不可编辑 run 被改动区间压到：去掉文本元素，保留 rPr 与其余子元素。
 * 注音 run 的文字就是被注字：被注字删掉了，注音也跟着整个去掉（不留只有注音、没有被注字的空壳）。
 */
function stripText(unit) {
  if (hasRuby(unit.xml)) return "";
  return unit.xml.replace(TEXT_CHILD_RE, (token) => (PAGE_OR_COLUMN_BR_RE.test(token) ? token : ""));
}

/**
 * 段落里没有任何 run 时，新 run 沿用段落标记的字符格式（去掉修订标记）。
 * pPr / rPr 都按嵌套配对取整个元素；w:pPrChange / w:rPrChange 里是修订前的旧格式，先去掉。
 */
function paragraphMarkTemplate(pXml) {
  const pPr = stripPropertyRevisions(balancedNodeXml(pXml, "pPr"));
  const markRPr = balancedNodeXml(pPr, "rPr");
  return { open: "<w:r>", rPr: markRPr.replace(PARA_MARK_ONLY_RE, "") };
}

/** 返回改写后的段落 XML；文本未变时原样返回。兼容自闭合空段 `<w:p/>`。 */
export function rewriteDocxParagraphText(pXml, text) {
  const xml = pXml.endsWith("/>") ? pXml.replace(/\s*\/>$/, "></w:p>") : pXml;
  const edits = planParagraphText(paragraphUnits(xml), text, {
    render: renderRun,
    defaultTpl: paragraphMarkTemplate(xml),
    tailOffset: xml.lastIndexOf("</w:p>"),
    strip: stripText,
  });
  return edits.length === 0 ? pXml : applyEdits(xml, edits);
}
