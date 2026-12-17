/** 问题表的纯函数：编号、回答正文与 AnswerRef 拼接、来源轮选取、筛选与显示状态。 */
import type { ChatSegment } from "../../../../entities/chat/types";
import type { KnownThreadQuestion, QuestionAnswerRef, ThreadQuestion } from "./questionApi";
import {
  QUESTION_ANSWER_BLOCK_SEPARATOR,
  QUESTION_ANSWER_LINE_SEPARATOR,
  QUESTION_ANSWER_OPTION_SEPARATOR,
  QUESTION_DELIVERY_MAX_ATTEMPTS,
  QUESTION_EXCERPT_MAX_CHARS,
  QUESTION_FILTER,
  QUESTION_FILTERS,
  QUESTION_NO_PREFIX,
  QUESTION_REF_TEXT_SEPARATOR,
  QUESTION_STATUS,
  type QuestionDisplayState,
  type QuestionFilter,
} from "./constants";

export function questionNo(question: Pick<ThreadQuestion, "no">): string {
  return `${QUESTION_NO_PREFIX}${question.no}`;
}

/** 回传失败：已答、还没送达，且宿主记的尝试次数已到上限。 */
export function isDeliveryFailed(question: ThreadQuestion): boolean {
  return (
    question.status === QUESTION_STATUS.ANSWERED &&
    question.delivery_attempts >= QUESTION_DELIVERY_MAX_ATTEMPTS
  );
}

export function displayState(question: KnownThreadQuestion): QuestionDisplayState {
  return isDeliveryFailed(question) ? QUESTION_FILTER.FAILED : question.status;
}

export function matchesFilter(question: ThreadQuestion, filter: QuestionFilter): boolean {
  if (filter === QUESTION_FILTER.ALL) return true;
  if (filter === QUESTION_FILTER.FAILED) return isDeliveryFailed(question);
  return question.status === filter;
}

export function filterQuestions<Q extends ThreadQuestion>(
  questions: readonly Q[],
  filter: QuestionFilter,
): Q[] {
  return questions.filter((question) => matchesFilter(question, filter));
}

export function countByFilter(
  questions: readonly ThreadQuestion[],
): Record<QuestionFilter, number> {
  const out = {} as Record<QuestionFilter, number>;
  for (const filter of QUESTION_FILTERS) out[filter] = filterQuestions(questions, filter).length;
  return out;
}

/** 一条回答的正文：选了选项时先写选项，再接补充说明。 */
export function answerContent(answerOption: string | null, answerText: string | null): string {
  const parts = [answerOption?.trim(), answerText?.trim()].filter((part): part is string =>
    Boolean(part),
  );
  return parts.join(QUESTION_ANSWER_OPTION_SEPARATOR);
}

export function canSubmitAnswer(answerOption: string | null, answerText: string): boolean {
  return answerContent(answerOption, answerText).length > 0;
}

/** 回传轮的 body：每条「Q-n：回答」，多条之间空一行。 */
export function composeAnswerBody(questions: readonly ThreadQuestion[]): string {
  return questions
    .map(
      (question) =>
        `${questionNo(question)}${QUESTION_ANSWER_LINE_SEPARATOR}${answerContent(
          question.answer_option,
          question.answer_text,
        )}`,
    )
    .join(QUESTION_ANSWER_BLOCK_SEPARATOR);
}

/** 问题 → `QuestionAnswerRef`：来源轮号未知（null）时不带 `turn_no`。 */
export function toAnswerRef(question: ThreadQuestion): QuestionAnswerRef {
  return {
    id: question.id,
    no: questionNo(question),
    from: question.source_kind,
    source_thread_id: question.source_thread_id,
    source_turn_id: question.source_turn_id,
    ...(question.source_turn_no !== null ? { turn_no: question.source_turn_no } : {}),
    text: `${question.title}${QUESTION_REF_TEXT_SEPARATOR}${question.body}`,
  };
}

export interface QuestionSource {
  sourceTurnId: string;
  sourceMessageId?: string;
  sourceSeqNo?: number;
  sourceExcerpt?: string;
}

const WHITESPACE = /\s+/g;

function excerptOf(text: string): string | undefined {
  const collapsed = text.replace(WHITESPACE, " ").trim();
  return collapsed ? collapsed.slice(0, QUESTION_EXCERPT_MAX_CHARS) : undefined;
}

/**
 * 「记一个问题」的出处：主对话当前最后一轮。优先最后一个 assistant 轮，没有就最后一个用户轮，
 * 都没有传空串；段 id / seqNo 取该轮最后一段，摘录取该轮最后一段有文字的内容。
 */
export function pickQuestionSource(segments: readonly ChatSegment[]): QuestionSource {
  const lastOf = (role: ChatSegment["role"]) =>
    [...segments].reverse().find((segment) => segment.role === role);
  const anchor = lastOf("assistant") ?? lastOf("user");
  if (!anchor) return { sourceTurnId: "" };
  const turn = segments
    .filter((segment) => segment.turnId === anchor.turnId)
    .sort((a, b) => a.seqNo - b.seqNo);
  const last = turn[turn.length - 1] ?? anchor;
  const withText = [...turn].reverse().find((segment) => segment.content.trim().length > 0);
  const sourceExcerpt = withText ? excerptOf(withText.content) : undefined;
  return {
    sourceTurnId: anchor.turnId,
    sourceMessageId: last.id,
    sourceSeqNo: last.seqNo,
    ...(sourceExcerpt ? { sourceExcerpt } : {}),
  };
}

/** 把选项输入（每行一个）规整成选项列表：去空、去重、截到上限。 */
export function parseOptions(raw: string, max: number): string[] {
  const seen = new Set<string>();
  for (const line of raw.split(QUESTION_ANSWER_OPTION_SEPARATOR)) {
    const value = line.trim();
    if (value) seen.add(value);
    if (seen.size >= max) break;
  }
  return [...seen];
}

/** 段 metadata 里的回答引用只信形状合法的 `no`；有一项不合法就整体当没有。 */
export function questionNosOf(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const nos: string[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) return [];
    const no: unknown = (item as { no?: unknown }).no;
    if (typeof no !== "string" || no.length === 0) return [];
    nos.push(no);
  }
  return nos;
}
