/**
 * 系统轮文案的取材：正文首行、问题表回答轮的问题号与标题、定时轮的标题与「延迟执行」。
 * 原位提示条与吸顶精简条共用。
 */
import { questionNosOf } from "../master-slave/question/questionModel";
import { QUESTION_REF_TEXT_SEPARATOR } from "../master-slave/question/constants";
import { peerPreview } from "../../peer-inbox/peerMessages";
import { parseScheduledTurnText } from "../../thread-schedule/scheduledTurnText";

/** 定时轮没有标题时的文案（chat namespace）。 */
export const SCHEDULE_UNTITLED_KEY = "thread_schedule.notice.untitled";

/** 用户段 metadata 里问题表回答引用的键（与 `QuestionAnswerTag` 读的是同一个）。 */
export const QUESTION_ANSWERS_FIELD = "questionAnswers";

export interface QuestionAnswerHead {
  /** 展示序号（Q-3）。 */
  no: string;
  /** 问题标题：`QuestionAnswerRef.text` 的第一段。 */
  title: string;
}

/** 正文第一行非空文字（去掉 Markdown 行首标记）。 */
export function firstLine(text: string): string {
  return peerPreview(text);
}

export interface ScheduledTurnParts {
  /** 定时项标题；旧格式（没有 `⏰` 头）取正文首行，都没有时为空串。 */
  title: string;
  /** 错过后补跑（「延迟执行」）。 */
  delayed: boolean;
  /** 可展开的原文：只留要做的事，不含 `⏰` 头。 */
  body: string;
}

/** 定时轮展示正文 → 标题 / 延迟执行 / 原文（格式见 `thread-schedule/scheduledTurnText`）。 */
export function scheduledTurnParts(text: string): ScheduledTurnParts {
  const { title, delayed, prompt } = parseScheduledTurnText(text);
  const body = prompt.trim();
  return { title: title || firstLine(body), delayed, body };
}

/** `metadata.questionAnswers` → 问题号与标题；形状不合法时为空。 */
export function questionAnswerHeads(raw: unknown): QuestionAnswerHead[] {
  const nos = questionNosOf(raw);
  if (!Array.isArray(raw) || nos.length === 0) return [];
  return nos.map((no, index) => {
    const text: unknown = (raw[index] as { text?: unknown }).text;
    const title = typeof text === "string" ? text.split(QUESTION_REF_TEXT_SEPARATOR)[0] : "";
    return { no, title: title.trim() };
  });
}
