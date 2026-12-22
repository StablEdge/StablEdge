import { useCallback, useEffect, useState } from "react";
import { CMD } from "../../platform/commands";
import { invokeCommand } from "../../platform/invoke";
import { ownsOfficeReplaceShortcut } from "../../features/office-find/useOfficeFindHotkeys";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import {
  PREF_KEY_HIDE_SHORTCUT_BEHAVIOR,
  isHideShortcut,
  resolveHideShortcutBehavior,
  type HideShortcutBehavior,
} from "./hideShortcut";

/** 与 `index.css` 中极简态规则对应。 */
export const CLEAN_MODE_CLASS = "se-clean-mode";

/** 窗口级隐藏快捷键（Windows Ctrl+H / macOS ⌃⌘H，见 `hideShortcutCombo`）：最小化，或隐去全部界面只留磨砂背景（再按一次 / Esc / 双击恢复）。 */
export function useHideShortcut() {
  const setPref = useUiPreferences((s) => s.set);
  const [cleanMode, setCleanMode] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);

  const perform = useCallback((behavior: Exclude<HideShortcutBehavior, "ask">) => {
    if (behavior === "clean") setCleanMode(true);
    else void invokeCommand<void>(CMD.WINDOW_MINIMIZE).catch(() => {});
  }, []);

  useEffect(() => {
    if (!cleanMode) return;
    const root = document.documentElement;
    root.classList.add(CLEAN_MODE_CLASS);
    return () => root.classList.remove(CLEAN_MODE_CLASS);
  }, [cleanMode]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const toggle = isHideShortcut(event);
      if (!toggle && !(cleanMode && event.key === "Escape")) return;
      // 焦点在声明了替换的 Office 编辑器里：Ctrl+H 归编辑器（打开替换），这里让位。
      // 极简态下界面不可见，仍由这里恢复。
      if (toggle && !cleanMode && ownsOfficeReplaceShortcut(event)) return;
      event.preventDefault();
      event.stopPropagation();
      if (cleanMode) {
        setCleanMode(false);
        return;
      }
      const behavior = resolveHideShortcutBehavior(useUiPreferences.getState().values);
      if (behavior === "ask") setDialogOpen(true);
      else perform(behavior);
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [cleanMode, perform]);

  const choose = useCallback(
    (behavior: Exclude<HideShortcutBehavior, "ask">) => {
      setDialogOpen(false);
      setPref(PREF_KEY_HIDE_SHORTCUT_BEHAVIOR, behavior);
      perform(behavior);
    },
    [perform, setPref],
  );

  return {
    cleanMode,
    exitCleanMode: useCallback(() => setCleanMode(false), []),
    dialogOpen,
    choose,
    cancelDialog: useCallback(() => setDialogOpen(false), []),
  };
}
