/**
 * 提问卡片失效（sidecar 已超时放弃或重启）后，用户的回答不再能送回原来那一轮。
 * 这里把回答整理成一条普通用户消息发出去，让对话接着走；对话正在进行时先排队。
 */
import type { TFunction } from "i18next";
import type { RenderTurn } from "../../../entities/chat/renderTypes";
import type { UserQuestionSpec } from "../../../entities/chat/types";
import { sendToThread } from "../sendToThread";

/** 旧版单题提问没有 `questions` 数组，卡片与转发都把它当成这个 id 的一题。 */
export const LEGACY_SINGLE_QUESTION_ID = "q1";
/** 同一题多选项之间的分隔。 */
const SELECTED_SEPARATOR = " / ";
/** 各段之间空一行，便于模型区分问题与回答。 */
const BLOCK_SEPARATOR = "\n\n";

interface RawAnswer {
  question_id?: unknown;
  selected?: unknown;
  free_text?: unknown;
}

function parseAnswers(answerJson: string): RawAnswer[] {
  try {
    const payload = JSON.parse(answerJson) as { answers?: unknown };
    return Array.isArray(payload.answers) ? (payload.answers as RawAnswer[]) : [];
  } catch {
    return [];
  }
}

/** 把卡片提交的 `{answers:[...]}` 转成可读的一段文字；解析不出时原样返回。 */
export function formatForwardedAnswer(
  questions: UserQuestionSpec[],
  answerJson: string,
  t: TFunction<"chat">,
): string {
  const answers = parseAnswers(answerJson);
  if (answers.length === 0) return answerJson;
  const blocks = [t("question.forwardMessage.header")];
  for (const item of answers) {
    const spec = questions.find((q) => q.id === String(item.question_id ?? ""));
    const selected = Array.isArray(item.selected) ? item.selected.map(String) : [];
    const freeText = typeof item.free_text === "string" ? item.free_text.trim() : "";
    const lines: string[] = [];
    if (spec?.question)
      lines.push(t("question.forwardMessage.question", { question: spec.question }));
    if (selected.length > 0) {
      lines.push(
        t("question.forwardMessage.answer", { answer: selected.join(SELECTED_SEPARATOR) }),
      );
      if (freeText) lines.push(t("question.forwardMessage.note", { text: freeText }));
    } else if (freeText) {
      lines.push(t("question.forwardMessage.answer", { answer: freeText }));
    }
    if (lines.length > 0) blocks.push(lines.join("\n"));
  }
  return blocks.join(BLOCK_SEPARATOR);
}

/** 按该对话当前的模型 / 模式 / 思考设置发出；对话忙时进入预发送队列。 */
export function forwardExpiredAnswer(threadId: string, content: string): void {
  sendToThread(threadId, content);
}

/**
 * `submitQuestionAnswer` 的 `onExpired`：在本轮里找到那张提问卡，把回答转成新消息发出。
 * 账号密码 / 密钥类提问的回答不进聊天流，一律不转发。
 */
export function forwardExpiredQuestion(
  turn: RenderTurn,
  threadId: string | null | undefined,
  questionId: string,
  answerJson: string,
  t: TFunction<"chat">,
): boolean {
  if (!threadId) return false;
  const part = turn.parts.find(
    (item) => item.type === "ask_question" && item.questionId === questionId,
  );
  if (!part || part.type !== "ask_question") return false;
  return forwardExpiredPart(part, threadId, answerJson, t);
}

type AskQuestionPart = Extract<RenderTurn["parts"][number], { type: "ask_question" }>;

/** 提问卡的题目列表；旧版单题没有 `questions` 数组，按一题处理。 */
export function askPartQuestions(part: AskQuestionPart): UserQuestionSpec[] {
  return part.questions && part.questions.length > 0
    ? part.questions
    : [
        {
          id: LEGACY_SINGLE_QUESTION_ID,
          question: part.question,
          options: part.options,
          allowMultiple: part.allowMultiple,
        },
      ];
}

/** 账号密码 / 密钥类提问：回答不进聊天流，失效后不能转成新消息。 */
export function isSecretAskPart(part: AskQuestionPart): boolean {
  return askPartQuestions(part).some((item) => item.inputKind);
}

/**
 * 同 `forwardExpiredQuestion`，但直接拿提问卡本身（输入框上方的悬浮作答没有整轮可找）。
 */
export function forwardExpiredPart(
  part: AskQuestionPart,
  threadId: string,
  answerJson: string,
  t: TFunction<"chat">,
): boolean {
  if (isSecretAskPart(part)) return false;
  forwardExpiredAnswer(threadId, formatForwardedAnswer(askPartQuestions(part), answerJson, t));
  return true;
}
