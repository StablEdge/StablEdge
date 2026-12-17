/**
 * 跨段替换（docx_replace_range）新建段落：照模板段落建空段、发新的 w14:paraId、补段落标记的 rPr。
 * 直接改（docx-range-edit）与修订（docx-range-tracked）两种写法共用。
 */
import { PARA_ID_RE, hexAllocator } from "./docx-comments-parts.mjs";
import { W14_NS, createW, elementChildren, isW, serializeXml, wChild } from "./docx-dom.mjs";

/** 新段落的标记 / 属性里不能照抄的修订（同一 w:id 不能出现两次）。 */
const CLONE_STRIP = new Set(["sectPr", "pPrChange", "ins", "del", "moveFrom", "moveTo", "rPrChange"]);
const PARA_ID_ATTRS = ["paraId", "textId"];
const PARA_ID_ALLOCATORS = new WeakMap();

/**
 * 本批新段落的 w14:paraId 发号器（同一份文档 DOM 共用，批内多条 op 不重号）：口径同批注写入，
 * 扫当前正文与包内各部件已用的值，从最大值 + 1 起发，小于 0x80000000。
 */
export async function paraIdAllocatorOf(ctx) {
  let next = PARA_ID_ALLOCATORS.get(ctx.doc);
  if (!next) {
    const texts = [serializeXml(ctx.doc)];
    for (const name of ctx.session.names) texts.push(await ctx.session.read(name));
    next = hexAllocator(texts, PARA_ID_RE);
    PARA_ID_ALLOCATORS.set(ctx.doc, next);
  }
  return next;
}

/**
 * 新段落：template 段落的开标签 + pPr（去掉分节、属性修订与标记修订）。w14:paraId / textId 不照抄：
 * 文档在用 paraId（template 带着）且给了 freshId 时换成新发的号，否则不写。
 */
export function paragraphLike(doc, template, freshId = null) {
  const p = template.cloneNode(false);
  for (const name of PARA_ID_ATTRS) if (p.hasAttributeNS(W14_NS, name)) p.removeAttributeNS(W14_NS, name);
  if (freshId && template.hasAttributeNS(W14_NS, "paraId")) {
    for (const name of PARA_ID_ATTRS) p.setAttributeNS(W14_NS, `w14:${name}`, freshId());
  }
  const pPr = wChild(template, "pPr");
  if (!pPr) return p;
  const clone = pPr.cloneNode(true);
  const strip = (el) => {
    for (const child of elementChildren(el)) if (isW(child, CLONE_STRIP)) el.removeChild(child);
  };
  strip(clone);
  const markRPr = wChild(clone, "rPr");
  if (markRPr) strip(markRPr);
  p.appendChild(clone);
  return p;
}

/** 段落标记的 rPr（没有就按 schema 位置建：pPr 首位，rPr 在 sectPr / pPrChange 之前）。 */
export function ensureMarkRPr(doc, pEl) {
  let pPr = wChild(pEl, "pPr");
  if (!pPr) {
    pPr = createW(doc, "pPr");
    pEl.insertBefore(pPr, pEl.firstChild);
  }
  let rPr = wChild(pPr, "rPr");
  if (!rPr) {
    rPr = createW(doc, "rPr");
    pPr.insertBefore(rPr, elementChildren(pPr).find((el) => isW(el, "sectPr") || isW(el, "pPrChange")) ?? null);
  }
  return rPr;
}
