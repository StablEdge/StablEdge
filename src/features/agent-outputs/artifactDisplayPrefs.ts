/**
 * 产物展示的两个主开关（设置 › 通用 › 对话 ›「产物展示」，11-18 用户定）。
 *
 * 存 ui_pref 通用键值表，值为 "1" / "0"；缺省视为开启，只有写入 "0" 才算关闭。
 * 两个开关互相独立；有新产物时的提醒（小窗 / 角标）也存 ui_pref，键和迁移见 artifactOutputPrefs。
 */
import { useUiPreferences } from "../../stores/uiPreferencesStore";

/** 右侧产物栏：关闭后隐藏产物入口、产物小窗与角标；「待确定」入口不受影响。 */
export const PREF_KEY_ARTIFACTS_SHOW_IN_SIDEBAR = "artifacts.showInSidebar";
/** 每轮结束处：助手回复末尾列出本轮产出的文件卡。 */
export const PREF_KEY_ARTIFACTS_SHOW_AT_TURN_END = "artifacts.showAtTurnEnd";

export type ArtifactDisplayPrefKey =
  | typeof PREF_KEY_ARTIFACTS_SHOW_IN_SIDEBAR
  | typeof PREF_KEY_ARTIFACTS_SHOW_AT_TURN_END;

const PREF_ON = "1";
const PREF_OFF = "0";

export function isArtifactDisplayPrefOn(value: string | undefined): boolean {
  return value !== PREF_OFF;
}

export function useArtifactDisplayPref(key: ArtifactDisplayPrefKey): boolean {
  return useUiPreferences((s) => isArtifactDisplayPrefOn(s.values[key]));
}

export function setArtifactDisplayPref(key: ArtifactDisplayPrefKey, enabled: boolean): void {
  useUiPreferences.getState().set(key, enabled ? PREF_ON : PREF_OFF);
}
