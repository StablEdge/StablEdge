import { useCallback } from "react";
import { useUiPreferences } from "../../../stores/uiPreferencesStore";
import { PREF_KEY_CHAT_EXPAND_PROCESS_FOLDS } from "../../../components/Layout/layoutPrefs";

const PREF_ON = "1";
const PREF_OFF = "0";

/**
 * 「展开所有执行过程」：设置 › 通用 › 对话布局 与顶部栏布局下拉里是同一个开关。
 * 只有 "1" 算开，缺省与其它值都是关。
 */
export function useExpandProcessFolds(): [boolean, (next: boolean) => void] {
  const enabled = useUiPreferences((s) => s.values[PREF_KEY_CHAT_EXPAND_PROCESS_FOLDS]) === PREF_ON;
  const setPref = useUiPreferences((s) => s.set);
  const setEnabled = useCallback(
    (next: boolean) => setPref(PREF_KEY_CHAT_EXPAND_PROCESS_FOLDS, next ? PREF_ON : PREF_OFF),
    [setPref],
  );
  return [enabled, setEnabled];
}
