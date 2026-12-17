/**
 * docx 写入路径（批注 / 修订）的 DOM 小工具，基于 @xmldom/xmldom。读路径（inspect）仍是正则扫描，不用这里。
 *
 * 定位约定：读路径给出的位置都是 document.xml 字符串里的偏移（match.index）。xmldom 解析时给每个元素记
 * lineNumber / columnNumber（元素开标签 `<` 所在行列，1 起），elementLocator 把偏移换成行列再找元素，
 * 保证写入路径动的就是 inspect 看到的那个元素。
 */
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";

export const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
export const W14_NS = "http://schemas.microsoft.com/office/word/2010/wordml";
export const W15_NS = "http://schemas.microsoft.com/office/word/2012/wordml";
export const W16CID_NS = "http://schemas.microsoft.com/office/word/2016/wordml/cid";
export const W16CEX_NS = "http://schemas.microsoft.com/office/word/2018/wordml/cex";
const ELEMENT_NODE = 1;
const LINE_BREAK_RE = /\r\n|\r|\n/g;

/** 严格解析：任何 warning / error / fatalError 都抛出（xmldom 默认对部分错误只告警）。 */
export function parseXml(xml, part = "xml") {
  const fail = (level) => (message) => {
    throw new Error(`${part} is not well-formed XML (${level}): ${message}`);
  };
  const parser = new DOMParser({
    onError: (level, message) => fail(level)(message),
  });
  const doc = parser.parseFromString(String(xml), "text/xml");
  if (!doc?.documentElement) throw new Error(`${part} has no root element`);
  return doc;
}

export function serializeXml(doc) {
  return new XMLSerializer().serializeToString(doc);
}

export function isElement(node) {
  return node?.nodeType === ELEMENT_NODE;
}

/** node 是不是 w:<local>（locals 可以是字符串或 Set）。 */
export function isW(node, locals) {
  if (!isElement(node) || node.namespaceURI !== W_NS) return false;
  return typeof locals === "string" ? node.localName === locals : locals.has(node.localName);
}

export function elementChildren(el) {
  return Array.from(el?.childNodes ?? []).filter(isElement);
}

export function wChildren(el, local) {
  return elementChildren(el).filter((child) => isW(child, local));
}

export function wChild(el, local) {
  return elementChildren(el).find((child) => isW(child, local)) ?? null;
}

/** root 下全部 w:<local> 后代（文档顺序，静态数组）。 */
export function wDescendants(root, local) {
  return Array.from(root.getElementsByTagNameNS(W_NS, local));
}

/** 最近的 w:<locals> 祖先（不含 node 自身），到 stop 为止（不含）。 */
export function closestW(node, locals, stop = null) {
  for (let cur = node?.parentNode; cur && cur !== stop; cur = cur.parentNode) {
    if (isW(cur, locals)) return cur;
  }
  return null;
}

export function wAttr(el, name) {
  return el?.getAttributeNS(W_NS, name) ?? "";
}

export function setWAttr(el, name, value) {
  el.setAttributeNS(W_NS, `w:${name}`, String(value));
}

export function createW(doc, local, attrs = {}) {
  const el = doc.createElementNS(W_NS, `w:${local}`);
  for (const [name, value] of Object.entries(attrs)) {
    if (value !== undefined && value !== null) setWAttr(el, name, value);
  }
  return el;
}

export function isAttached(node, doc) {
  let cur = node;
  while (cur && cur !== doc) cur = cur.parentNode;
  return cur === doc;
}

export function remove(node) {
  node?.parentNode?.removeChild(node);
}

/** 把 el 的子节点原位移到它前面，再删掉 el。 */
export function unwrap(el) {
  const parent = el.parentNode;
  while (el.firstChild) parent.insertBefore(el.firstChild, el);
  parent.removeChild(el);
}

export function insertAfter(node, ref) {
  ref.parentNode.insertBefore(node, ref.nextSibling);
}

/** 只剩空白文本、没有元素子节点。 */
export function isEmptyElement(el) {
  return elementChildren(el).length === 0 && !String(el.textContent ?? "").trim();
}

/** 按 schema 顺序插入子元素：插到 order 里排在它后面的第一个已有子元素之前。 */
export function insertInOrder(parent, child, order) {
  const rank = order.indexOf(child.localName);
  const next = elementChildren(parent).find((el) => order.indexOf(el.localName) > rank);
  parent.insertBefore(child, next ?? null);
}

/** 偏移 → 元素：按 xmldom 记下的开标签行列找。xml 必须是 doc 的解析源串。 */
export function elementLocator(xml, doc) {
  const lineStarts = [0];
  for (const m of String(xml).matchAll(LINE_BREAK_RE)) lineStarts.push(m.index + m[0].length);
  const byPosition = new Map();
  const walk = (node) => {
    for (const child of elementChildren(node)) {
      byPosition.set(`${child.lineNumber}:${child.columnNumber}`, child);
      walk(child);
    }
  };
  walk(doc);
  return (offset) => {
    let line = lineStarts.length - 1;
    while (line > 0 && lineStarts[line] > offset) line -= 1;
    return byPosition.get(`${line + 1}:${offset - lineStarts[line] + 1}`) ?? null;
  };
}
