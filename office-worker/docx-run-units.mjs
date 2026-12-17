/**
 * 段落的 run 单元（DOM 版）：文本与可编辑判定直接复用 docx-run-text.mjs 的 paragraphUnits（与 inspect 同口径），
 * 再按偏移找到对应的 DOM 元素。修订模式编辑与批注锚点都在这里把 run 按段内文本偏移切开。
 */
import { paragraphUnits } from "./docx-run-text.mjs";
import { createW, elementChildren, isW, setWAttr, wChild } from "./docx-dom.mjs";

const XML_NS = "http://www.w3.org/XML/1998/namespace";
const TAB = "\t";
const LINE_BREAK = "\n";
const TOKEN_RE = /\t|\n|[^\t\n]+/g;
/** 段落标记 rPr 里只属于修订、不能搬进 run rPr 的子元素。 */
const MARK_ONLY = new Set(["ins", "del", "moveFrom", "moveTo", "rPrChange"]);
/** 切开 run 时，后面几段里要换新 w:id 的修订元素（同一个 id 不能出现两次）。 */
const RUN_REVISION_TAGS = ["rPrChange"];

/**
 * ctx：{ docXml, locate }；span：{ start, end }（段落在 docXml 里的区间）。
 * 返回 [{ el, text, editable, s, e }]，s / e 是段内最终版文本偏移。
 */
export function runUnits(ctx, span) {
  const pXml = ctx.docXml.slice(span.start, span.end);
  let offset = 0;
  return paragraphUnits(pXml).map((unit) => {
    const el = ctx.locate(span.start + unit.start);
    if (!isW(el, "r")) throw new Error(`run at offset ${span.start + unit.start} not found in document DOM`);
    const s = offset;
    offset += unit.text.length;
    return { el, text: unit.text, editable: unit.editable, s, e: offset };
  });
}

/** 文本 → run 内容节点：\t → w:tab，\n → w:br，其余 → w:<textTag xml:space="preserve">。 */
export function contentNodes(doc, text, textTag = "t") {
  return (String(text).match(TOKEN_RE) ?? []).map((token) => {
    if (token === TAB) return createW(doc, "tab");
    if (token === LINE_BREAK) return createW(doc, "br");
    const el = createW(doc, textTag);
    el.setAttributeNS(XML_NS, "xml:space", "preserve");
    el.appendChild(doc.createTextNode(token));
    return el;
  });
}

/** 以 template 的开标签与 rPr 新建 run；stripHistory 时去掉 rPr 里的格式修订（新写入的文字没有旧格式）。 */
export function buildRun(doc, template, text, { stripHistory = false, textTag = "t" } = {}) {
  const run = template.cloneNode(false);
  const rPr = wChild(template, "rPr");
  if (rPr) {
    const clone = rPr.cloneNode(true);
    if (stripHistory) for (const child of elementChildren(clone)) if (isW(child, "rPrChange")) clone.removeChild(child);
    run.appendChild(clone);
  }
  for (const node of contentNodes(doc, text, textTag)) run.appendChild(node);
  return run;
}

/** 段里没有可编辑 run 时的模板：段落标记的字符格式（去掉修订标记）。 */
export function markTemplate(doc, pEl) {
  const run = createW(doc, "r");
  const rPr = wChild(wChild(pEl, "pPr"), "rPr");
  if (!rPr) return run;
  const clone = rPr.cloneNode(true);
  for (const child of elementChildren(clone)) if (isW(child, MARK_ONLY)) clone.removeChild(child);
  run.appendChild(clone);
  return run;
}

function refreshRevisionIds(run, ids) {
  for (const tag of RUN_REVISION_TAGS) {
    for (const el of Array.from(run.getElementsByTagName(`w:${tag}`))) setWAttr(el, "id", ids.next());
  }
}

/**
 * 把可编辑单元在 cuts（段内文本偏移）处切开，返回新的单元数组；不可编辑单元不切。
 * 切出的第一段沿用原 run 里的修订 id，后面几段换新 id。
 */
export function splitUnits(doc, units, cuts, ids) {
  const out = [];
  for (const unit of units) {
    const inner = [...new Set(cuts)].filter((c) => c > unit.s && c < unit.e).sort((a, b) => a - b);
    if (!unit.editable || inner.length === 0) {
      out.push(unit);
      continue;
    }
    const bounds = [unit.s, ...inner, unit.e];
    for (let i = 0; i < bounds.length - 1; i += 1) {
      const text = unit.text.slice(bounds[i] - unit.s, bounds[i + 1] - unit.s);
      const el = buildRun(doc, unit.el, text);
      if (i > 0) refreshRevisionIds(el, ids);
      unit.el.parentNode.insertBefore(el, unit.el);
      out.push({ el, text, editable: true, s: bounds[i], e: bounds[i + 1] });
    }
    unit.el.parentNode.removeChild(unit.el);
  }
  return out;
}

/** 按 mapping（如 { t: "delText", instrText: "delInstrText" }）改 run 里文本元素的标签名，属性与子节点不变。 */
export function renameTextElements(doc, root, mapping) {
  for (const [from, to] of Object.entries(mapping)) {
    for (const el of Array.from(root.getElementsByTagName(`w:${from}`))) {
      const next = createW(doc, to);
      for (const a of Array.from(el.attributes)) next.setAttributeNS(a.namespaceURI, a.name, a.value);
      while (el.firstChild) next.appendChild(el.firstChild);
      el.parentNode.replaceChild(next, el);
    }
  }
}
