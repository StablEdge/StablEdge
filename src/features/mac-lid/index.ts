/** macOS「合盖继续工作」（保护清单 §47）。文案在 `settings` 命名空间的 `macLid.*`。 */
export { BatteryThresholdChoice, LidStatusText } from "./LidAwakeControls";
export {
  lidApprovalPending,
  lidPromptDue,
  lidWizardStepAvailable,
  MAC_LID_TESTID,
  PREF_KEY_MAC_LID_PROMPT_SETTLED,
} from "./constants";
export { LidApprovalRow, LID_LOGIN_ITEM_APP } from "./LidApprovalRow";
export { LidAwakeTeaserRow, LidAwakeWizardStep } from "./LidAwakeWizardStep";
export { useLidAwake } from "./useLidAwake";
export type { LidAwakeController } from "./useLidAwake";
export { useLidAwakeTraySync } from "./useLidAwakeTraySync";
