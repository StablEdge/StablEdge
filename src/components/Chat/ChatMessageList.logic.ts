import type { RenderTurn } from "../../stores/chatStore";
import { isPlanExecuting } from "../../stores/planHelpers";

export type PlanPart = Extract<RenderTurn["parts"][number], { type: "plan" }>;
export type TodoListPart = Extract<RenderTurn["parts"][number], { type: "todo_list" }>;

export interface ActivePlanPart {
  part: PlanPart;
  turnId: string;
}

export interface DockedTodoPart {
  part: TodoListPart;
  turnId: string;
}

export function findActivePlanPart(turns: RenderTurn[]): ActivePlanPart | null {
  for (let turnIndex = turns.length - 1; turnIndex >= 0; turnIndex -= 1) {
    const turn = turns[turnIndex];
    for (let partIndex = turn.parts.length - 1; partIndex >= 0; partIndex -= 1) {
      const part = turn.parts[partIndex];
      if (part.type === "plan" && isPlanExecuting(part.plan)) {
        return { part, turnId: turn.turnId };
      }
    }
  }
  return null;
}

/**
 * 整个对话里**最后一张** todo 清单仍有未完成项时返回它，用于显示在输入框上方的进度条。
 * 不限于最新一轮：中途插几轮别的对话、agent 没再更新清单，进度也不能消失。
 * agent 经常丢下旧清单另起一张，所以只看最后一张：它已全部完成就不显示，
 * 更早那些没打完勾的旧清单留在正文原位。
 */
export function findDockedTodoPart(turns: RenderTurn[]): DockedTodoPart | null {
  for (let turnIndex = turns.length - 1; turnIndex >= 0; turnIndex -= 1) {
    const turn = turns[turnIndex];
    for (let partIndex = turn.parts.length - 1; partIndex >= 0; partIndex -= 1) {
      const part = turn.parts[partIndex];
      if (part.type !== "todo_list") continue;
      const unfinished = part.todos.some((todo) => todo.status !== "completed");
      return unfinished ? { part, turnId: turn.turnId } : null;
    }
  }
  return null;
}
