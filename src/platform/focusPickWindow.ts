/**
 * 终端版专注的选择小窗（label `focus-picker-<pick_id>`）的窗口身份。
 *
 * 宿主（`src-tauri/src/focus/pick_window.rs`）隐藏建窗、加载同一个前端入口；App.tsx 据此
 * 分流到 `features/focus/pickWindow`。这个前缀故意不进宿主 codegen（`windows::ALL`），
 * 两边各写一份同值常量：改这里时同步改 `src-tauri/src/ipc/constants/windows.rs`
 * 的 `FOCUS_PICKER_WINDOW_PREFIX`。
 */
import { currentWindowLabel } from "./windowIdentity";

export const FOCUS_PICKER_WINDOW_PREFIX = "focus-picker-";

/** label 是否为专注选择小窗。 */
export function isFocusPickWindowLabel(label: string): boolean {
  return (
    label.startsWith(FOCUS_PICKER_WINDOW_PREFIX) && label.length > FOCUS_PICKER_WINDOW_PREFIX.length
  );
}

/** 当前前端是否运行在专注选择小窗里。 */
export function isFocusPickWindow(): boolean {
  return isFocusPickWindowLabel(currentWindowLabel());
}

/** 本小窗对应的这次选择的 id；不在小窗里时为 `null`。 */
export function currentFocusPickId(): string | null {
  const label = currentWindowLabel();
  return isFocusPickWindowLabel(label) ? label.slice(FOCUS_PICKER_WINDOW_PREFIX.length) : null;
}
