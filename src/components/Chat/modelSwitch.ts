import type { RenderTurn } from "../../stores/chatStore";
import type { RenderRound } from "../../stores/historyWindow";
import type { UserQuestionAnchor } from "./useQuestionNav";

export interface ModelSwitch {
  /** 分割线画在这一轮之前：用户发消息时选的新模型就画在该用户消息上方。 */
  beforeTurnId: string;
  from: string;
  to: string;
}

/**
 * 每一轮之前最近一次助手回复所用的模型；之前没有记录时为空串。
 * 已加载轮次里找不到时用 `fallback`（整条对话的导航索引）补，避免远处补页的首轮漏画。
 */
export function precedingModelByRound(
  rounds: RenderRound[],
  fallback?: Map<string, string>,
): Map<string, string> {
  const result = new Map<string, string>();
  let last = "";
  for (const round of rounds) {
    if (!last) last = fallback?.get(round.id) ?? "";
    result.set(round.id, last);
    for (const turn of round.turns) {
      if (turn.role === "assistant" && turn.modelKey) last = turn.modelKey;
    }
  }
  return result;
}

export function findModelSwitches(turns: RenderTurn[], precedingModelKey: string): ModelSwitch[] {
  const switches: ModelSwitch[] = [];
  let last = precedingModelKey;
  turns.forEach((turn, index) => {
    if (turn.role !== "assistant" || !turn.modelKey) return;
    if (last && turn.modelKey !== last) {
      const previous = turns[index - 1];
      switches.push({
        beforeTurnId: previous?.role === "user" ? previous.turnId : turn.turnId,
        from: last,
        to: turn.modelKey,
      });
    }
    last = turn.modelKey;
  });
  return switches;
}

/** 导航索引里每条问题之前最近一次记录的模型。 */
export function precedingModelByQuestion(questions: UserQuestionAnchor[]): Map<string, string> {
  const result = new Map<string, string>();
  let last = "";
  for (const question of questions) {
    result.set(question.turnId, last);
    if (question.modelKey) last = question.modelKey;
  }
  return result;
}

/** 导航里需要标出模型切换的问题，键为问题的 turnId。 */
export function questionModelSwitches(questions: UserQuestionAnchor[]): Map<string, ModelSwitch> {
  const result = new Map<string, ModelSwitch>();
  let last = "";
  for (const question of questions) {
    if (!question.modelKey) continue;
    if (last && question.modelKey !== last) {
      result.set(question.turnId, {
        beforeTurnId: question.turnId,
        from: last,
        to: question.modelKey,
      });
    }
    last = question.modelKey;
  }
  return result;
}
