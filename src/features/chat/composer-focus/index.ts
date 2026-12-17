/**
 * 对话输入框焦点恢复的入口：在 `main.tsx` 渲染前调用一次，整个页面生命周期只装一次。
 *
 * 不分平台：切页 / 切对话后聚焦、切回窗口后还焦点在各平台上语义相同；宿主窗口焦点只作
 * DOM 焦点事件不可靠时（WebView2 失活）的兜底，订阅方式与 `ime-anchor` 一致。
 */
import { subscribeWindowFocus } from "../../../platform/windowFocus";
import { installComposerFocusRestore } from "./composerFocusRestore";

const ignoreInitialFocus = () => {};

export function installComposerFocusGuard(): () => void {
  // 订阅时的现状不算一次「获焦 / 失焦」：首帧的输入框聚焦由「重新显示」那条路径负责。
  return installComposerFocusRestore({
    focusSource: (listener) => subscribeWindowFocus(listener, ignoreInitialFocus),
  });
}
