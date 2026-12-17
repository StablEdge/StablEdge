/**
 * 把 Tauri 拖拽事件（`tauri://drag-*`）的 `position` 解析为 webview DOM 元素。
 *
 * 字段名叫 `PhysicalPosition`，实际单位随平台而异（tauri-runtime-wry 原样转发 wry 的值）：
 * - Windows：WebView2 走 `ScreenToClient`，是**物理像素**，需按 `devicePixelRatio` 换回 CSS 像素；
 * - macOS：WKWebView 用 `draggingLocation`，是窗口坐标系的**点**，即逻辑像素；
 * - Linux：webkitgtk 用 GTK 拖拽坐标，同为逻辑像素。
 * 后两者若也除以 DPR，Retina 上命中点会落到真实位置的一半处（左上方），松手在对话框里
 * 却被判进文件区等左侧面板。
 */
export function elementFromTauriDropPosition(pos?: { x: number; y: number }): Element | null {
  const point = clientPointFromTauriPosition(pos);
  return point ? document.elementFromPoint(point.x, point.y) : null;
}

/** Tauri 拖拽 `position` → 视口 CSS 坐标（单位换算同上）。 */
export function clientPointFromTauriPosition(pos?: {
  x: number;
  y: number;
}): { x: number; y: number } | null {
  if (!pos) return null;
  const scale = dragPositionIsPhysical() ? window.devicePixelRatio || 1 : 1;
  return { x: pos.x / scale, y: pos.y / scale };
}

function dragPositionIsPhysical(): boolean {
  return navigator.platform
    ? /^win/i.test(navigator.platform)
    : /windows/i.test(navigator.userAgent);
}
