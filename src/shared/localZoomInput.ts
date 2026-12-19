/**
 * 文档区（Word / Excel）自带缩放的平台口径（保护清单：Office ⌘ 适配）。
 *
 * - 缩放滚轮：Ctrl+滚轮与触控板捏合（WebKit / Chromium 都以 ctrlKey=true 送出）两个平台都认；
 *   macOS 上再认 ⌘+滚轮（全局 `useAppZoomShortcuts` 在 macOS 上也把 ⌘+滚轮当缩放）。Windows 口径不变。
 * - 本地缩放声明：只在 macOS 上给文档容器标 `data-app-zoom`，让全局缩放让路；Windows 不标，行为不变
 *   （Windows 上文档区的 Ctrl+滚轮本来就被局部监听 preventDefault，全局据此让出）。
 */
import { isMacOS } from "../platform/os";
import { APP_ZOOM_ATTR, type AppZoomOwner } from "./appZoomOwner";

export function isZoomWheel(
  e: Pick<WheelEvent, "ctrlKey" | "metaKey">,
  mac: boolean = isMacOS(),
): boolean {
  return e.ctrlKey || (mac && Boolean(e.metaKey));
}

/** macOS 上给 `el` 标本地缩放；返回撤销函数（只摘自己标的）。其它平台什么都不做。 */
export function claimLocalZoomOnMac(
  el: HTMLElement,
  owner: AppZoomOwner,
  mac: boolean = isMacOS(),
): () => void {
  if (!mac || el.hasAttribute(APP_ZOOM_ATTR)) return () => undefined;
  el.setAttribute(APP_ZOOM_ATTR, owner);
  return () => {
    if (el.getAttribute(APP_ZOOM_ATTR) === owner) el.removeAttribute(APP_ZOOM_ATTR);
  };
}
