/**
 * 注释附带的计算样式：保存时对每个元素读 `getComputedStyle`，取协议里的 6 项。
 * 值来自预览页面，属于不可信数据：只截断到 `HTML_ANNOTATION_STYLE_VALUE_MAX_CHARS`，不解释。
 */
import {
  HTML_ANNOTATION_STYLE_VALUE_MAX_CHARS,
  type HtmlAnnotationStyles,
} from "../../../generated/htmlAnnotationProtocol";

/** 协议字段 → CSS 属性名。`background` 简写读不到时退回 `background-color`。 */
const STYLE_PROPS: Readonly<Record<keyof HtmlAnnotationStyles, readonly string[]>> = {
  color: ["color"],
  background: ["background", "background-color"],
  font_size: ["font-size"],
  font_family: ["font-family"],
  display: ["display"],
  position: ["position"],
};

const STYLE_KEYS = Object.keys(STYLE_PROPS) as (keyof HtmlAnnotationStyles)[];

/** 截到协议上限；不加省略后缀，保证不超过 schema 的 maxLength。 */
export function clipStyleValue(value: string): string {
  return value.trim().slice(0, HTML_ANNOTATION_STYLE_VALUE_MAX_CHARS);
}

function readProp(style: CSSStyleDeclaration, props: readonly string[]): string {
  for (const prop of props) {
    const value = style.getPropertyValue(prop);
    if (value.trim()) return clipStyleValue(value);
  }
  return "";
}

/** 元素的计算样式；读不到（没有 window、跨文档异常）或 6 项全空时返回 null。 */
export function elementStyles(el: Element): HtmlAnnotationStyles | null {
  const view = el.ownerDocument.defaultView;
  if (!view) return null;
  let style: CSSStyleDeclaration;
  try {
    style = view.getComputedStyle(el);
  } catch {
    return null;
  }
  const styles = {} as HtmlAnnotationStyles;
  for (const key of STYLE_KEYS) styles[key] = readProp(style, STYLE_PROPS[key]);
  return STYLE_KEYS.some((key) => styles[key]) ? styles : null;
}

/** 外部数据（chip 属性、消息原文）→ 样式；不是对象返回 null，各项非字符串按空串。 */
export function stylesFromUnknown(data: unknown): HtmlAnnotationStyles | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const r = data as Record<string, unknown>;
  const styles = {} as HtmlAnnotationStyles;
  for (const key of STYLE_KEYS) {
    const value = r[key];
    styles[key] = typeof value === "string" ? clipStyleValue(value) : "";
  }
  return styles;
}
