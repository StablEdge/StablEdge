/**
 * Preview HTML 的 CSS / 文本序列化工具（纯函数）。
 *
 * 把 React `CSSProperties` 序列化为内联 style 字符串，供 pptxPreviewHtml 生成
 * 自包含 HTML 片段（用于缩略图、未来导出 / 原生 WebView 截图）。仅本地数据，
 * 不引入任何远程资源。
 */
import type { CSSProperties } from "react";

/** 数值保持无单位的 CSS 属性（其余数值统一按 px 处理）。 */
const UNITLESS_PROPS = new Set<string>([
  "fontWeight",
  "lineHeight",
  "flex",
  "flexGrow",
  "flexShrink",
  "opacity",
  "zIndex",
]);

function camelToKebab(prop: string): string {
  return prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
}

/** 把 CSSProperties 序列化成 `a:b;c:d` 内联样式串；undefined/null 跳过。 */
export function styleToCss(style: CSSProperties): string {
  const out: string[] = [];
  for (const [key, value] of Object.entries(style)) {
    if (value === undefined || value === null) continue;
    const cssValue =
      typeof value === "number" && !UNITLESS_PROPS.has(key) ? `${value}px` : String(value);
    out.push(`${camelToKebab(key)}:${cssValue}`);
  }
  return out.join(";");
}

/** 转义 HTML 文本节点内容。 */
export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** 转义 HTML 属性值（含引号）。 */
export function escapeAttr(value: string): string {
  return escapeHtml(value).replace(/"/g, "&quot;");
}
