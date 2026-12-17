/**
 * 产物窗口宽度偏好：按账号全局一份，存整数 px（ui_prefs.db，经 useUiPreferences）。
 *
 * 各栏的窗口都订阅同一份值；拖动时只改本栏的本地宽度，松手才写回，其余栏随订阅同步。
 */
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { artifactDrawerWidthFromPref } from "./drawerSizing";

export const PREF_KEY_ARTIFACT_DRAWER_WIDTH = "artifactDrawer.width";

/** 订阅保存的宽度（已夹取，缺省为默认宽度）。 */
export function useArtifactDrawerSavedWidth(): number {
  const raw = useUiPreferences((s) => s.values[PREF_KEY_ARTIFACT_DRAWER_WIDTH]);
  return artifactDrawerWidthFromPref(raw);
}

export function readArtifactDrawerWidth(): number {
  return artifactDrawerWidthFromPref(
    useUiPreferences.getState().values[PREF_KEY_ARTIFACT_DRAWER_WIDTH],
  );
}

export function writeArtifactDrawerWidth(width: number): void {
  useUiPreferences
    .getState()
    .set(
      PREF_KEY_ARTIFACT_DRAWER_WIDTH,
      String(artifactDrawerWidthFromPref(String(Math.round(width)))),
    );
}
