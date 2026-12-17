import { PREF_KEY_TERMINAL_PANEL_HIDDEN } from "../../components/Layout/layoutPrefs";
import { useTerminalStore } from "../../stores/terminalStore";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { TERMINAL_FOCUS_EVENT } from "./constants";

/** 终端区显隐切换后 xterm 要过一两帧才挂到可见位置，再发聚焦。 */
function dispatchFocusAfterLayout(shellId: string): void {
  window.requestAnimationFrame(() =>
    window.requestAnimationFrame(() =>
      window.dispatchEvent(new CustomEvent(TERMINAL_FOCUS_EVENT, { detail: shellId })),
    ),
  );
}

/** 在终端区里切到这个会话并聚焦；终端区被隐藏时一并显示出来。 */
export function focusTerminalSession(shellId: string): void {
  useUiPreferences.getState().set(PREF_KEY_TERMINAL_PANEL_HIDDEN, "0");
  useTerminalStore.getState().setActive(shellId);
  dispatchFocusAfterLayout(shellId);
}
