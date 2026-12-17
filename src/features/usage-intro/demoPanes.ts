import { USAGE_INTRO_STEP_DEFS } from "./constants";
import type { IntroStage } from "./introStore";

/** Demo 里需要引导打开的两栏；对话区始终显示。 */
export type IntroDemoPane = "file" | "editor";

export type IntroDemoPanes = Record<IntroDemoPane, boolean>;

function revealStepIndex(pane: IntroDemoPane): number {
  return USAGE_INTRO_STEP_DEFS.findIndex((step) => "reveals" in step && step.reveals === pane);
}

/**
 * 当前步骤下 Demo 展开了哪几栏（纯函数）：欢迎卡和打开前的步骤只有对话区，走到「打开」那一步
 * 起展开，往回翻到它之前又收起，和新版默认布局一致。
 */
export function introDemoPanes(stage: IntroStage, stepIndex: number): IntroDemoPanes {
  const shown = (pane: IntroDemoPane) => {
    const at = revealStepIndex(pane);
    return stage === "tour" && at >= 0 && stepIndex >= at;
  };
  return { file: shown("file"), editor: shown("editor") };
}
