/**
 * 主界面缩放快捷键（Ctrl+滚轮、Ctrl+= / - / 0，见 `components/Layout/useAppZoomShortcuts`）
 * 的让出标记：自带缩放的组件在自己的根元素上标 `data-app-zoom`。
 *
 * - `modal`：挂载期间整体让出（媒体查看器：Ctrl+0 是「适应窗口」，滚轮缩放的是图片）；
 * - `local`：事件发生在该元素内部时让出（编辑区图片预览等自带滚轮缩放的画布；
 *   画布自己的滚轮监听已拦下冒泡，这里是兜底）。
 * - `wheel`：只有滚轮事件在该元素内部时让出，⌘= / ⌘- / ⌘0 仍归主界面（macOS 上 Word 文档区：
 *   ⌘+滚轮缩放文档，但文档没有键盘缩放，按键照旧缩放整个应用）。
 */
export const APP_ZOOM_ATTR = "data-app-zoom";

export const APP_ZOOM_OWNER = {
  MODAL: "modal",
  LOCAL: "local",
  WHEEL: "wheel",
} as const;

export type AppZoomOwner = (typeof APP_ZOOM_OWNER)[keyof typeof APP_ZOOM_OWNER];
