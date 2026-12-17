import { selectLowGraphicsLocked, useThemeStore } from "../../../../stores/themeStore";

/**
 * 「语言与外观」页上低图形开关的状态（从 `GeneralTab.tsx` 拆出）。
 *
 * Linux 判为低性能时锁定：开关显示为开、不可操作；用户自己的偏好原样保留（待定不算锁定）。
 */
export function useLowGraphicsSetting() {
  const lowGraphicsLocked = useThemeStore(selectLowGraphicsLocked);
  const lowGraphicsPref = useThemeStore((s) => s.lowGraphics);
  const setLowGraphics = useThemeStore((s) => s.setLowGraphics);
  return { lowGraphics: lowGraphicsPref || lowGraphicsLocked, lowGraphicsLocked, setLowGraphics };
}

/** 窗口背景那一行的提示键：被锁定 > 开了低图形；都不是时为空，用主题覆盖提示。 */
export function backdropLowGraphicsHintKey(
  locked: boolean,
  lowGraphics: boolean,
): "general.backdrop.lowGraphicsLockedHint" | "general.backdrop.lowGraphicsHint" | null {
  if (locked) return "general.backdrop.lowGraphicsLockedHint";
  return lowGraphics ? "general.backdrop.lowGraphicsHint" : null;
}
