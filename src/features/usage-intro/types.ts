import type { USAGE_INTRO_STEP_DEFS } from "./constants";

export type UsageIntroStepDef = (typeof USAGE_INTRO_STEP_DEFS)[number];
export type UsageIntroStepId = UsageIntroStepDef["id"];

export type UsageIntroStep = {
  /** 首次导览为 {@link UsageIntroStepId}；页面导览为 `<页>.<步>`（如 `kb.tabs`）。 */
  id: UsageIntroStepId | `${string}.${string}`;
  target: string;
  /** 打开这一栏的真实入口，和 `target` 一起高亮（只有引导打开的步骤有）。 */
  entryTarget?: string;
  title: string;
  body: string;
};
