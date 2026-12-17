/**
 * 给被注释元素生成一条在当前文档里唯一的 CSS 选择器，供 Agent 定位源码。
 *
 * 顺序：`data-se-id` → `data-testid` → 唯一 `#id` → 最近带 id 的祖先 + `nth-of-type` 路径 →
 * 从 `html` 起的完整 `nth-of-type` 路径。每一步都用 `querySelectorAll` 验证唯一性。
 */
import { HTML_ANNOTATION_SELECTOR_MAX_CHARS } from "../../../generated/htmlAnnotationProtocol";
import { clipText } from "./htmlAnnotationReference";

const STABLE_ATTRS = ["data-se-id", "data-testid"] as const;

/** `CSS.escape` 的兜底（jsdom / 旧环境）：转义非标识符字符与开头数字。 */
export function cssEscape(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(value);
  return value
    .replace(/[^\w-]/g, (ch) => `\\${ch}`)
    .replace(/^(\d)/, (digit) => `\\3${digit} `)
    .replace(/^-(\d)/, (_m, digit: string) => `-\\3${digit} `);
}

function isUnique(doc: Document, selector: string): boolean {
  try {
    return doc.querySelectorAll(selector).length === 1;
  } catch {
    return false;
  }
}

function attrSelector(el: Element, attr: string): string | null {
  const value = el.getAttribute(attr);
  return value ? `[${attr}="${value.replace(/["\\]/g, "\\$&")}"]` : null;
}

function idSelector(el: Element): string | null {
  return el.id ? `#${cssEscape(el.id)}` : null;
}

/** `tag:nth-of-type(n)`；同级只有一个同名元素时省掉序号。 */
function stepOf(el: Element): string {
  const tag = el.tagName.toLowerCase();
  const parent = el.parentElement;
  if (!parent) return tag;
  const same = Array.from(parent.children).filter((child) => child.tagName === el.tagName);
  return same.length === 1 ? tag : `${tag}:nth-of-type(${same.indexOf(el) + 1})`;
}

function pathFrom(el: Element, stop: (node: Element) => string | null): string {
  const steps: string[] = [];
  let node: Element | null = el;
  while (node) {
    const anchor = node === el ? null : stop(node);
    if (anchor) return [anchor, ...steps].join(" > ");
    steps.unshift(stepOf(node));
    node = node.parentElement;
  }
  return steps.join(" > ");
}

export function uniqueSelector(el: Element): string {
  const doc = el.ownerDocument;
  for (const attr of STABLE_ATTRS) {
    const selector = attrSelector(el, attr);
    if (selector && isUnique(doc, selector)) return clip(selector);
  }
  const own = idSelector(el);
  if (own && isUnique(doc, own)) return clip(own);
  const anchored = pathFrom(el, (node) => {
    const selector = idSelector(node);
    return selector && isUnique(doc, selector) ? selector : null;
  });
  if (isUnique(doc, anchored)) return clip(anchored);
  return clip(pathFrom(el, () => null));
}

function clip(selector: string): string {
  return clipText(selector, HTML_ANNOTATION_SELECTOR_MAX_CHARS);
}
