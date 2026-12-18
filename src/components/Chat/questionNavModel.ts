/**
 * 对话问题导航的数据层：问题锚点类型、摘要截断、从本地轮次收集问题与比较。
 *
 * 从 useQuestionNav 拆出的纯函数，不依赖 React；外部仍经 `./useQuestionNav` 再导出引用。
 */
import type { RenderTurn } from "../../stores/chatStore";
import {
  sameSource,
  sourceDisplayText,
  sourceFromText,
  type QuestionSourceInfo,
} from "../../features/chat/question-nav/questionSource";

export const QUESTION_NAV_PREVIEW_TRUNCATE = 300;

/** 来源字段见 `QuestionSourceInfo`：来信 / 子代理结论在导航里各画一种标签行。 */
export interface UserQuestionAnchor extends QuestionSourceInfo {
  turnId: string;
  content: string;
  seqNo?: number;
  /** 逐段索引返回的精确位置；同 seqNo 的用户轮不能只靠序号定位。 */
  segmentId?: string;
  /** 这条问题得到的回复所用的模型；用于在导航里标出模型切换。 */
  modelKey?: string;
}

/** 本地轮次里每条用户消息之后第一段带模型记录的助手回复。 */
export function replyModelByUserTurn(turns: RenderTurn[]): Map<string, string> {
  const result = new Map<string, string>();
  let pendingUserTurnId: string | null = null;
  for (const turn of turns) {
    if (turn.role === "user") {
      pendingUserTurnId = turn.turnId;
    } else if (pendingUserTurnId && turn.modelKey) {
      result.set(pendingUserTurnId, turn.modelKey);
      pendingUserTurnId = null;
    }
  }
  return result;
}

/** 导航摘要：按来源取正文里该显示的部分，压成一行并截断。 */
export function questionPreview(raw: string, source: QuestionSourceInfo = {}): string {
  return sourceDisplayText(raw, source)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, QUESTION_NAV_PREVIEW_TRUNCATE);
}

export function collectUserQuestions(turns: RenderTurn[]): UserQuestionAnchor[] {
  const models = replyModelByUserTurn(turns);
  const out: UserQuestionAnchor[] = [];
  for (const turn of turns) {
    if (turn.role !== "user") continue;
    const modelKey = models.get(turn.turnId);
    const source = sourceFromText(turn.userText, turn.systemOrigin);
    out.push({
      ...source,
      turnId: turn.turnId,
      content: questionPreview(turn.userText || "", source),
      ...(modelKey ? { modelKey } : {}),
    });
  }
  return out;
}

export function sameQuestions(a: UserQuestionAnchor[], b: UserQuestionAnchor[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (
      a[i].turnId !== b[i].turnId ||
      a[i].content !== b[i].content ||
      a[i].seqNo !== b[i].seqNo ||
      a[i].segmentId !== b[i].segmentId ||
      a[i].modelKey !== b[i].modelKey ||
      !sameSource(a[i], b[i])
    ) {
      return false;
    }
  }
  return true;
}
