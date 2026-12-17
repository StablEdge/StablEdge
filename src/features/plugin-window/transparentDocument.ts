import { useLayoutEffect, type CSSProperties } from "react";
import { pluginSurfaceTheme } from "../plugin-workspace/surface";

/** 透明无框窗口时挂在 `<html>` 上的作用域标记（不改全局 token）。 */
export const PLUGIN_WINDOW_TRANSPARENT_ATTR = "data-plugin-window-transparent";
export const ROOT_ELEMENT_ID = "root";
const TRANSPARENT = "transparent";
/**
 * 插件文档未声明 color-scheme 时的取值（`normal` 按 light 渲染）。壳页文档根也用它：
 * 深色 color-scheme 会让 Chromium 给顶层画布与表单控件换深色底。
 */
export const PLUGIN_DEFAULT_COLOR_SCHEME = "normal";

/**
 * 壳页 iframe 的样式。Chromium 规则：iframe 元素与其文档根的 color-scheme 不一致时，
 * 给 iframe 画一层不透明 canvas 底（深色约 #121212）——桌宠类插件「整窗近黑直角底」就是它。
 *
 * - `themeSynced=false`（插件还没 `ready()`，或从不调用）：插件文档根是默认值，iframe 也用默认值；
 * - `themeSynced=true`：SDK 已把插件文档根写成宿主主题（`sdk_theme_script.rs`，主题变化同步），
 *   iframe 跟着用宿主主题。
 */
export function transparentFrameStyle(isDark: boolean, themeSynced: boolean): CSSProperties {
  return {
    background: TRANSPARENT,
    colorScheme: themeSynced ? pluginSurfaceTheme(isDark) : PLUGIN_DEFAULT_COLOR_SCHEME,
  };
}

function targets(doc: Document): HTMLElement[] {
  const root = doc.getElementById(ROOT_ELEMENT_ID);
  return [doc.documentElement, doc.body, ...(root ? [root] : [])];
}

/**
 * 透明无框窗口：把 html / body / #root 的底色钉成透明（内联样式压过 index.css 与低图形、
 * 极简态等 html 级规则），color-scheme 用默认值。返回还原函数。
 */
export function applyTransparentDocument(doc: Document = document): () => void {
  const elements = targets(doc);
  const previous = elements.map((element) => ({
    element,
    // plugin-window-bg: allow — 只记下原值以便还原，不写底色。
    background: element.style.background,
    colorScheme: element.style.colorScheme,
  }));
  doc.documentElement.setAttribute(PLUGIN_WINDOW_TRANSPARENT_ATTR, "true");
  for (const element of elements) {
    element.style.background = TRANSPARENT;
    element.style.colorScheme = PLUGIN_DEFAULT_COLOR_SCHEME;
  }
  return () => {
    doc.documentElement.removeAttribute(PLUGIN_WINDOW_TRANSPARENT_ATTR);
    for (const item of previous) {
      // plugin-window-bg: allow — 窗口不再是透明无框时还原原值。
      item.element.style.background = item.background;
      item.element.style.colorScheme = item.colorScheme;
    }
  };
}

/** `enabled` 取 `isTransparentFramelessWindow(...)` 的结果；绘制前生效，不闪底色。 */
export function useTransparentDocument(enabled: boolean): void {
  useLayoutEffect(() => (enabled ? applyTransparentDocument() : undefined), [enabled]);
}
