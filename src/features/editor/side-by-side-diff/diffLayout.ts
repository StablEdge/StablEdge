import { useCallback } from "react";
import { useUiPreferences } from "../../../stores/uiPreferencesStore";
import {
  DEFAULT_DIFF_LAYOUT,
  DIFF_LAYOUT,
  DIFF_SIDE_BY_SIDE_MIN_WIDTH,
  PREF_KEY_EDITOR_DIFF_LAYOUT,
  type DiffLayout,
} from "./constants";

const KNOWN_LAYOUTS: ReadonlySet<string> = new Set(Object.values(DIFF_LAYOUT));

/** 偏好库里的原始值 → 布局；缺失或无法识别时取默认（并排）。 */
export function parseDiffLayout(raw: string | undefined): DiffLayout {
  return raw !== undefined && KNOWN_LAYOUTS.has(raw) ? (raw as DiffLayout) : DEFAULT_DIFF_LAYOUT;
}

/**
 * 实际渲染的布局：用户选了并排、但对比区宽度不足时临时退回单栏，不改写用户的选择。
 * `width` 为 0 表示尚未测量（首帧 / 隐藏中），此时按用户选择渲染，避免闪一下单栏。
 */
export function effectiveDiffLayout(pref: DiffLayout, width: number): DiffLayout {
  if (pref !== DIFF_LAYOUT.SIDE_BY_SIDE) return pref;
  if (width > 0 && width < DIFF_SIDE_BY_SIDE_MIN_WIDTH) return DIFF_LAYOUT.INLINE;
  return pref;
}

/** 「并排 / 单栏」的用户选择，存在 UI 偏好库（跨重启保留）。 */
export function useDiffLayoutPref(): [DiffLayout, (layout: DiffLayout) => void] {
  const raw = useUiPreferences((s) => s.values[PREF_KEY_EDITOR_DIFF_LAYOUT]);
  const setPref = useUiPreferences((s) => s.set);
  const setLayout = useCallback(
    (layout: DiffLayout) => setPref(PREF_KEY_EDITOR_DIFF_LAYOUT, layout),
    [setPref],
  );
  return [parseDiffLayout(raw), setLayout];
}
