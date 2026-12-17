import { useCallback } from "react";
import { useUiPreferences } from "../../../stores/uiPreferencesStore";
import { PREF_KEY_EDITOR_PREVIEW_SPLIT_RATIO } from "./constants";
import { clampPreviewSplitRatio, parsePreviewSplitRatio } from "./previewSplitLayout";

/** 并排比例（左栏占比）：全局一个值，存在 UI 偏好库。写入只应在拖动松手时调用一次。 */
export function usePreviewSplitRatio(): [number, (ratio: number) => void] {
  const raw = useUiPreferences((s) => s.values[PREF_KEY_EDITOR_PREVIEW_SPLIT_RATIO]);
  const setPref = useUiPreferences((s) => s.set);
  const setRatio = useCallback(
    (ratio: number) =>
      setPref(PREF_KEY_EDITOR_PREVIEW_SPLIT_RATIO, String(clampPreviewSplitRatio(ratio))),
    [setPref],
  );
  return [parsePreviewSplitRatio(raw), setRatio];
}
