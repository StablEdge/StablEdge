/**
 * 主 WebView 浮层（modal / 遮罩）与内嵌浏览器子视图的遮挡协调。
 *
 * 内嵌浏览器是原生子 WebView（宿主 `Window::add_child`），在操作系统合成
 * 层面永远绘制在主 WebView 之上——DOM 的 z-index 无法盖过它。任何覆盖
 * 编辑器区域的全屏浮层（更新公告、对话工作区布局编辑 overlay 等）打开时必须
 * 先把"当前可见"的浏览器子视图临时隐藏，关闭时恢复。
 *
 * 设计：
 * - **可见性真相源**取 `browserTabManager` 的显隐记账快照，恢复时只重显
 *   挂起前可见的标签，不会误显示本就隐藏（切走 / 手动隐藏 / 编辑器收起）
 *   的 hot 标签；
 * - **引用计数**支持浮层嵌套：最后一个浮层关闭才真正恢复；
 * - 浮层打开期间无法切换编辑器标签（被遮罩挡住），快照不会失效。
 * - OverlayShell / ModalShell 默认调用本 hook；切走对话 keep-alive 页也要挂起，
 *   因为 CSS `hidden` 卸不掉原生 HWND。
 * - 业务代码不直接引入这里的挂起原语，统一从 `shared/ui/overlay/browserAvoidance` 接入
 *   （`browserAvoidance.architecture.test.ts` 静态检查）。
 */
import { useEffect } from "react";
import { useEditorStore } from "./editorStore";
import { isBrowserTab } from "./editorTabs";
import { BROWSER_TAB_STATE } from "../components/editor/constants";
import {
  beginBrowserOverlaySuspend,
  endBrowserOverlaySuspend,
  seedOverlayRestoreTabIds,
  setBrowserVisible,
  snapshotVisibleBrowserTabIds,
  takeOverlayRestoreTabIds,
} from "./browserTabManager";

let overlayCount = 0;
let visualSuspended = false;
const listeners = new Set<() => void>();

function emitOverlayState(): void {
  for (const listener of listeners) listener();
}

/** 供浏览器占位层订阅挂起状态，确保原生视图隐藏时立即露出最近快照。 */
export function subscribeBrowserOverlaySuspend(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getBrowserOverlaySuspendedSnapshot(): boolean {
  return visualSuspended;
}

/** 浮层打开：隐藏当前可见的浏览器子视图（嵌套浮层只在首个生效）。 */
export function suspendBrowserViewsForOverlay(): void {
  overlayCount += 1;
  beginBrowserOverlaySuspend();
  if (overlayCount > 1) return;
  visualSuspended = true;
  emitOverlayState();
  const suspendedTabIds = snapshotVisibleBrowserTabIds();
  seedOverlayRestoreTabIds(suspendedTabIds);
  const tabs = useEditorStore.getState().tabs ?? [];
  for (const tab of tabs.filter(isBrowserTab)) {
    if (suspendedTabIds.includes(tab.id)) void setBrowserVisible(tab, false);
  }
}

/** 浮层关闭：最后一个浮层退出时恢复挂起前可见的浏览器子视图。 */
export function resumeBrowserViewsForOverlay(): void {
  if (overlayCount === 0) return;
  overlayCount -= 1;
  endBrowserOverlaySuspend();
  if (overlayCount > 0) return;
  const restoreTabIds = takeOverlayRestoreTabIds();
  const tabs = useEditorStore.getState().tabs ?? [];
  const restores: Promise<void>[] = [];
  for (const tab of tabs.filter(isBrowserTab)) {
    // 挂起期间标签可能被关闭 / LRU 回收，仅对仍 hot 的实例恢复显示。
    if (restoreTabIds.includes(tab.id) && tab.state === BROWSER_TAB_STATE.HOT) {
      restores.push(setBrowserVisible(tab, true));
    }
  }
  void Promise.allSettled(restores).then(() => {
    if (overlayCount > 0) return;
    visualSuspended = false;
    emitOverlayState();
  });
}

/** 登出 / 切账号：清掉模块级计数，避免下一会话把挂起态当成还开着。 */
export function resetBrowserOverlaySuspend(): void {
  const changed = overlayCount > 0 || visualSuspended;
  overlayCount = 0;
  takeOverlayRestoreTabIds();
  visualSuspended = false;
  if (changed) emitOverlayState();
}

/**
 * 浮层组件用 hook：`active = true` 期间挂起浏览器子视图，卸载 / 关闭时恢复。
 * 必须在组件的条件 return 之前无条件调用（React hooks 规则）。
 */
export function useSuspendBrowserViewsForOverlay(active: boolean): void {
  useEffect(() => {
    if (!active) return undefined;
    suspendBrowserViewsForOverlay();
    return () => resumeBrowserViewsForOverlay();
  }, [active]);
}
