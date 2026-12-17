import { getCurrentWindow } from "@tauri-apps/api/window";
import { hardenUnlisten } from "./listen";
import { logger } from "./log";
import { inPluginWindow, subscribePluginWindowFocus } from "./pluginWindowListen";

/**
 * 订阅当前原生窗口的聚焦状态：先报订阅时的当前值，之后每次变化回调。
 *
 * WebView2 宿主窗口失活时 DOM `blur` / `document.hasFocus()` 不会随之变化，
 * 需要按窗口焦点暂停的动画必须以原生窗口事件为准。
 *
 * 需要区分「订阅时的现状」与「之后真的变了」的调用方（岛的失焦收起就是）传
 * `onInitial`：首帧的 `false` 只说明窗口此刻不在前台，不代表刚刚失焦——胶囊是在
 * 点击小球之后才挂上的，让它获得焦点的那次激活早于订阅。
 *
 * 插件窗口没有 event / window 插件权限，改走宿主白名单订阅（`pluginWindowListen.ts`）。
 */
export async function subscribeWindowFocus(
  listener: (focused: boolean) => void,
  onInitial?: (focused: boolean) => void,
): Promise<() => void> {
  try {
    if (inPluginWindow()) {
      const { unlisten, initial } = await subscribePluginWindowFocus(listener);
      if (onInitial) onInitial(initial);
      else listener(initial);
      return unlisten;
    }
    const appWindow = getCurrentWindow();
    const unlisten = hardenUnlisten(
      await appWindow.onFocusChanged(({ payload }) => listener(payload)),
    );
    const initial = await appWindow.isFocused();
    if (onInitial) onInitial(initial);
    else listener(initial);
    return unlisten;
  } catch (error) {
    logger.warn(`订阅窗口焦点失败: ${String(error)}`);
    return () => {};
  }
}
