/**
 * PPT 段落文本改写：按 run 保留格式（公共前后缀差异，见 run-text-diff.mjs）。
 * 段落文本口径与前端 PPT 模型一致：a:r 取 a:t 文本，a:br 记作 "\n"，a:fld 不计入
 * （前端模型不渲染域文本，计入会让人工编辑的 op 误删域）。
 */
import { directChildren, escapeText, expandSelfClosing, unescapeText } from "./ooxml-scan.mjs";
import { applyEdits, planParagraphText } from "./run-text-diff.mjs";
import { DEFAULT_RUN_PROPS, TAG } from "./pptx-constants.mjs";
import { firstChild } from "./pptx-props.mjs";

const TEXT_INNER_RE = /<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>|<a:t(?:\s[^>]*)?\/>/;
const LINE_BREAK = "\n";

function runText(runXml) {
  return unescapeText(runXml.match(TEXT_INNER_RE)?.[1] ?? "");
}

function runProps(xml) {
  return firstChild(xml, TAG.RUN_PROPS)?.xml ?? "";
}

/** 段落没有可参照的 run 时，新 run 沿用段落结束标记的字符格式。 */
function endParaAsRunProps(paragraphXml) {
  const end = firstChild(paragraphXml, TAG.END_PARA_PROPS)?.xml;
  if (!end) return DEFAULT_RUN_PROPS;
  return end.replace(/^<a:endParaRPr\b/, "<a:rPr").replace(/<\/a:endParaRPr>$/, "</a:rPr>");
}

function renderRun(rPr, text) {
  return text
    .split(LINE_BREAK)
    .map((line) => `<a:r>${rPr}<a:t>${escapeText(line)}</a:t></a:r>`)
    .join(`<a:br>${rPr}</a:br>`);
}

function paragraphUnits(paragraphXml) {
  return directChildren(paragraphXml)
    .filter((c) => c.name === TAG.RUN || c.name === TAG.BREAK)
    .map((c) =>
      c.name === TAG.RUN
        ? { start: c.start, end: c.end, text: runText(c.xml), editable: true, tpl: runProps(c.xml) }
        : { start: c.start, end: c.end, text: LINE_BREAK, editable: false, tpl: runProps(c.xml) },
    );
}

function tailOffset(paragraphXml) {
  const end = firstChild(paragraphXml, TAG.END_PARA_PROPS);
  return end ? end.start : paragraphXml.lastIndexOf("</a:p>");
}

/** 返回改写后的段落 XML；文本未变时原样返回。 */
export function rewriteParagraphText(paragraphXml, text) {
  const xml = expandSelfClosing(paragraphXml, TAG.PARAGRAPH);
  const edits = planParagraphText(paragraphUnits(xml), text, {
    render: renderRun,
    defaultTpl: endParaAsRunProps(xml),
    tailOffset: tailOffset(xml),
    // a:br 的换行被删掉时整个 a:br 去掉。
    strip: () => "",
  });
  return edits.length === 0 ? paragraphXml : applyEdits(xml, edits);
}

export function paragraphText(paragraphXml) {
  return paragraphUnits(paragraphXml)
    .map((u) => u.text)
    .join("");
}

/** inspect 用：段落内 run（含换行）的 id 与文本；无 run 的空段给出前端同口径的合成 r0。 */
export function paragraphRuns(paragraphXml, paragraphId) {
  const runs = [];
  directChildren(paragraphXml).forEach((c, index) => {
    if (c.name === TAG.RUN) runs.push({ run_id: `${paragraphId}-r${index}`, text: runText(c.xml) });
    if (c.name === TAG.BREAK) runs.push({ run_id: `${paragraphId}-r${index}`, text: LINE_BREAK });
  });
  return runs.length > 0 ? runs : [{ run_id: `${paragraphId}-r0`, text: "" }];
}

/** 新段落：沿用参照段落的 a:pPr 与首个 run 格式。 */
export function cloneParagraphWithText(referenceXml, text) {
  const xml = expandSelfClosing(referenceXml, TAG.PARAGRAPH);
  const pPr = firstChild(xml, TAG.PARAGRAPH_PROPS)?.xml ?? "";
  const firstRun = directChildren(xml).find((c) => c.name === TAG.RUN);
  const rPr = firstRun ? runProps(firstRun.xml) : endParaAsRunProps(xml);
  return `<a:p>${pPr}${text ? renderRun(rPr, text) : ""}</a:p>`;
}
