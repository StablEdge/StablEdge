import { LOW_GRAPHICS_ATTR } from "./constants";

/**
 * 把低图形开关映射到根节点属性。效果全部由 index.css 的全局规则承担，组件不读这个开关：
 * 弱 GPU 上 WebView2 会退到软件渲染，逐个组件判断既漏不完也挡不住第三方样式。
 */
export function applyLowGraphics(
  enabled: boolean,
  root: HTMLElement | undefined = typeof document === "undefined"
    ? undefined
    : document.documentElement,
): void {
  if (!root) return;
  if (enabled) root.setAttribute(LOW_GRAPHICS_ATTR, "");
  else root.removeAttribute(LOW_GRAPHICS_ATTR);
}
