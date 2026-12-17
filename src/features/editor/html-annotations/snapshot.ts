/**
 * 悬停 / 点选元素的摘录：悬停标签、可注释目标的归一，以及写进注释的 text / html 片段。
 * 摘录来自预览页面，属于不可信数据，这里只做折叠与截断，不解释内容。
 */
import {
  HTML_ANNOTATION_HTML_MAX_CHARS,
  HTML_ANNOTATION_TEXT_MAX_CHARS,
} from "../../../generated/htmlAnnotationProtocol";
import { DATA_URI_PLACEHOLDER, DATA_URI_RE, LABEL_MAX_CLASSES } from "./constants";
import { clipText } from "./htmlAnnotationReference";

const DISPLAY_CONTENTS = "contents";
/** 不作为注释目标的根元素：命中它们等于没命中具体内容。 */
const ROOT_TAGS = new Set(["HTML", "BODY"]);

/** `html` / `body`：它们不作为注释目标，框选提示和父子切换也到此为止。 */
export function isRootElement(el: Element): boolean {
  return ROOT_TAGS.has(el.tagName);
}

/** 没有盒子：`display: contents`，或外接矩形宽 / 高为零。框选与父子切换复用同一判定。 */
export function isBoxless(el: Element): boolean {
  const view = el.ownerDocument.defaultView;
  if (view && view.getComputedStyle(el).display === DISPLAY_CONTENTS) return true;
  const rect = el.getBoundingClientRect();
  return rect.width <= 0 || rect.height <= 0;
}

/**
 * 命中点 → 注释目标：没有盒子（零尺寸、`display: contents`）的元素向上找有盒子的祖先；
 * 命中 `html` / `body` 视为没有目标。
 */
export function resolveTarget(hit: Element | null): Element | null {
  let node = hit;
  while (node && !ROOT_TAGS.has(node.tagName) && isBoxless(node)) node = node.parentElement;
  return node && !ROOT_TAGS.has(node.tagName) ? node : null;
}

/** 悬停标签：`tag#id.class1.class2 · W×H`（尺寸是 iframe 内 CSS 像素）。 */
export function elementLabel(el: Element): string {
  const tag = el.tagName.toLowerCase();
  const id = el.id ? `#${el.id}` : "";
  const classes = Array.from(el.classList)
    .slice(0, LABEL_MAX_CLASSES)
    .map((name) => `.${name}`)
    .join("");
  const rect = el.getBoundingClientRect();
  return `${tag}${id}${classes} · ${Math.round(rect.width)}×${Math.round(rect.height)}`;
}

/** 元素可见文字：空白折叠后截到协议上限。 */
export function elementText(el: Element): string {
  const raw = el instanceof HTMLElement && el.innerText ? el.innerText : (el.textContent ?? "");
  return clipText(raw.replace(/\s+/g, " ").trim(), HTML_ANNOTATION_TEXT_MAX_CHARS);
}

/** 元素 outerHTML：内联 base64 资源换成占位符后截到协议上限。 */
export function elementHtml(el: Element): string {
  const html = el.outerHTML.replace(DATA_URI_RE, DATA_URI_PLACEHOLDER);
  return clipText(html, HTML_ANNOTATION_HTML_MAX_CHARS);
}
