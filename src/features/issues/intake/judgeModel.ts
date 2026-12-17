/**
 * 研判模型（设置 › 接入 › 收进待办）：默认跟随 Agent，可单独选一个模型。
 *
 * 宿主字段 `IntakeSettings.judgeModelKey` 已在 Rust 源头加上（`#[specta(optional)]`），但
 * `src/generated/commands.ts` 要等维护者跑 `codegen:commands` 才有。在那之前用这里的交叉类型过渡；
 * codegen 之后把 `IntakeSettingsWithJudgeModel` 换回生成的 `IntakeSettings` 即可。
 */
import type { IntakeSettings } from "../../../generated/commands";

export type IntakeSettingsWithJudgeModel = IntakeSettings & { judgeModelKey?: string | null };

/** 下拉里「跟随 Agent」的值；保存时转成不带字段（宿主按 `None` 处理）。 */
export const JUDGE_MODEL_FOLLOW = "";

export function judgeModelKeyOf(settings: IntakeSettings): string {
  return (settings as IntakeSettingsWithJudgeModel).judgeModelKey?.trim() ?? JUDGE_MODEL_FOLLOW;
}

export function withJudgeModelKey(
  settings: IntakeSettings,
  key: string,
): IntakeSettingsWithJudgeModel {
  const trimmed = key.trim();
  return trimmed === JUDGE_MODEL_FOLLOW ? settings : { ...settings, judgeModelKey: trimmed };
}

export type JudgeModelState =
  /** 模型清单还没拿到：不下结论，不标红。 */
  | { kind: "loading" }
  /** 一个可用模型都没有：整段标红，给「选模型」入口。 */
  | { kind: "noModel" }
  /** 选中的模型已不在可用清单里：研判会回落到 Agent 模型。 */
  | { kind: "stale"; key: string }
  | { kind: "ok" };

export interface JudgeModelInput {
  loaded: boolean;
  availableKeys: readonly string[];
  value: string;
}

export function judgeModelState({
  loaded,
  availableKeys,
  value,
}: JudgeModelInput): JudgeModelState {
  if (!loaded) return { kind: "loading" };
  if (availableKeys.length === 0) return { kind: "noModel" };
  if (value !== JUDGE_MODEL_FOLLOW && !availableKeys.includes(value)) {
    return { kind: "stale", key: value };
  }
  return { kind: "ok" };
}
