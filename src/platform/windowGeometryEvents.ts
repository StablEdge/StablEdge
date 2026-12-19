import { getCurrentWindow } from "@tauri-apps/api/window";
import { hardenUnlisten } from "./listen";
import { logger } from "./log";

/**
 * 订阅主窗口原生几何变化。
 *
 * DOM `resize` 无法覆盖“窗口尺寸相同、但被拖到另一块 DPI 不同的屏幕”这一类变化，
 * 因此浏览器子 WebView 的物理边界同步必须同时感知 moved / scale changed。
 */
export async function subscribeMainWindowGeometryChanges(
  listener: () => void,
): Promise<() => void> {
  try {
    const appWindow = getCurrentWindow();
    const unlisteners = (
      await Promise.all([
        appWindow.onMoved(listener),
        appWindow.onResized(listener),
        appWindow.onScaleChanged(listener),
      ])
    ).map(hardenUnlisten);
    return () => {
      for (const unlisten of unlisteners) unlisten();
    };
  } catch (error) {
    logger.warn(`订阅主窗口几何变化失败: ${String(error)}`);
    return () => {};
  }
}

/**
 * 当前窗口是否处于展开态（最大化或全屏）。
 *
 * 查询失败返回 `null` 而不是 `false`：调用方据此保留上一次的判断，一次 IPC 失败
 * 不该让窗口外观来回跳。
 */
export async function queryCurrentWindowExpanded(): Promise<boolean | null> {
  try {
    const appWindow = getCurrentWindow();
    const [maximized, fullscreen] = await Promise.all([
      appWindow.isMaximized(),
      appWindow.isFullscreen(),
    ]);
    return maximized || fullscreen;
  } catch (error) {
    logger.warn(`查询窗口展开态失败: ${String(error)}`);
    return null;
  }
}
