/**
 * 输入法锚点重锚的入口：只在 Windows 宿主里装护栏，在 `main.tsx` 渲染前调用一次。
 *
 * 主触发是渲染进程自己的 window `focus`（护栏内部监听）；这里接上的宿主窗口焦点只作兜底，
 * 见 `imeReanchor.ts` 文件头。
 */
import { isWindowsHost } from "../../platform/hostPlatform";
import { subscribeWindowFocus } from "../../platform/windowFocus";
import { installImeReanchorGuard } from "./imeReanchor";

export { isImeReanchoring } from "./reanchorFlag";

const ignoreInitialFocus = () => {};

/** 装上全局护栏；非 Windows 宿主返回空卸载函数。 */
export function installImeAnchorGuard(): () => void {
  if (!isWindowsHost()) return () => {};
  // 订阅时的现状不算一次「获焦」：首帧已由页面自己聚焦，不需要重锚。
  return installImeReanchorGuard({
    focusSource: (listener) => subscribeWindowFocus(listener, ignoreInitialFocus),
  });
}
