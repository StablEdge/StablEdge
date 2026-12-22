/**
 * 首次使用导览还在（或马上要）占着屏幕时，macOS 授权向导不自动弹（mac 分支，保护清单 §98）。
 *
 * 新装走完初始化向导后，导览欢迎卡和授权向导会在同一刻满足弹出条件，授权向导是模态框，
 * 把导览盖住了。导览判定（新老用户）是异步的，所以「还没判定」也算占着；判定完、导览收起
 * （走完 / 跳过 / 稍后再说）、布局询问也答完之后，再弹授权向导。
 */
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { PREF_KEY_USAGE_INTRO_COMPLETED } from "../usage-intro/constants";
import { isUsageIntroSkippedByEnv } from "../usage-intro/gate";
import { useIntroStore } from "../usage-intro/introStore";

export interface IntroBusyInput {
  /** 导览判定已做完（新用户已激活，或老用户已记成看过）。 */
  activated: boolean;
  /** 导览 overlay 正在显示（首次导览或页面导览）。 */
  active: boolean;
  /** 首次导览刚结束，正在问要不要编辑布局。 */
  layoutPromptPending: boolean;
  /** 偏好里记着首次导览已完成。 */
  introCompleted: boolean;
  /** E2E 构建跳过导览。 */
  skippedByEnv: boolean;
}

export function isIntroBusy(input: IntroBusyInput): boolean {
  if (input.skippedByEnv) return false;
  if (input.active || input.layoutPromptPending) return true;
  return !input.activated && !input.introCompleted;
}

export function useIntroBusy(): boolean {
  const activated = useIntroStore((s) => s.activated);
  const active = useIntroStore((s) => s.active);
  const layoutPromptPending = useIntroStore((s) => s.layoutPromptPending);
  const introCompleted = useUiPreferences((s) => s.values[PREF_KEY_USAGE_INTRO_COMPLETED] === "1");
  return isIntroBusy({
    activated,
    active,
    layoutPromptPending,
    introCompleted,
    skippedByEnv: isUsageIntroSkippedByEnv(),
  });
}
