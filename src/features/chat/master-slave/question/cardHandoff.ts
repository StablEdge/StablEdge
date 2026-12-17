/**
 * 卡表同步（ask_user 提问卡镜像进表的 agent_card 记录）：
 * 在「待确定」里回答时，先照常调用 thread_question_answer（宿主据此暂停认领
 * QUESTION_CARD_HANDOFF_MS），再把答案经原卡片的提交路径（submitQuestionAnswer →
 * AGENT_SUBMIT_QUESTION_ANSWER）交给仍在等待的卡片；卡片收下后由 sidecar 通知宿主把记录
 * 标为已送达，表这边只靠宿主事件刷新。卡片已超时或不在本窗口时什么都不做，宿主到期后自己回传。
 */
import type { ChatSegment } from "../../../../entities/chat/types";
import {
  isMirrorQuestion,
  questionViaCardId,
  THREAD_QUESTION_SOURCE_KIND,
} from "../../../../platform/threadQuestionCommands";
import { logger } from "../../../../platform/log";
import { useChatStore } from "../../../../stores/chatStore";
import type { KnownThreadQuestion } from "./questionApi";
import { QUESTION_CARD_HANDOFF_MS } from "./constants";

const ASK_QUESTION_SEG_TYPE = "ask_question";
/** 旧版单题卡没有 `questions` 数组时的题目 id（与卡片组件一致）。 */
const LEGACY_QUESTION_ID = "q1";

/** 判断用到的对话状态切片（便于测试直接构造）。 */
export interface CardWaitState {
  segmentsByThread: Record<string, ChatSegment[] | undefined>;
  renderPagesByThread?: Record<string, { segments?: ChatSegment[] } | undefined>;
  streamingByThread: Record<string, unknown>;
}

function cardSegment(state: CardWaitState, threadId: string, cardId: string): ChatSegment | null {
  const segments = [
    ...(state.segmentsByThread[threadId] ?? []),
    ...(state.renderPagesByThread?.[threadId]?.segments ?? []),
  ];
  return (
    segments.find(
      (segment) =>
        segment.segType === ASK_QUESTION_SEG_TYPE && segment.metadata?.questionId === cardId,
    ) ?? null
  );
}

function questionIdsOf(segment: ChatSegment): { id: string; secret: boolean }[] {
  const raw: unknown = segment.metadata?.questions;
  if (!Array.isArray(raw) || raw.length === 0) return [{ id: LEGACY_QUESTION_ID, secret: false }];
  return raw.map((item: unknown) => {
    const spec = (typeof item === "object" && item !== null ? item : {}) as {
      id?: unknown;
      inputKind?: unknown;
    };
    return { id: String(spec.id ?? LEGACY_QUESTION_ID), secret: Boolean(spec.inputKind) };
  });
}

/**
 * 提问卡是否还在等待作答：卡在本窗口已加载的段里、还没回答也没失效、所在对话这一轮仍在跑
 * （ask_user 阻塞本轮，轮结束时卡片就被置为失效），且不是账号密码 / 密钥类卡片
 * （这类回答不能经表转交）。
 */
export function isCardWaiting(state: CardWaitState, threadId: string, cardId: string): boolean {
  const segment = cardSegment(state, threadId, cardId);
  if (!segment) return false;
  const meta = segment.metadata ?? {};
  if (meta.answer !== undefined || meta.answerExpired) return false;
  if (!state.streamingByThread[threadId]) return false;
  return !questionIdsOf(segment).some((item) => item.secret);
}

/**
 * 表里的回答 → 卡片答案 JSON（与卡片提交同形）：答案记在卡片第一题上，
 * 多题卡的其余题留空（镜像记录只有一条标题）。
 */
export function cardAnswerJson(
  segment: ChatSegment,
  answerOption: string | null,
  answerText: string,
): string {
  const ids = questionIdsOf(segment);
  return JSON.stringify({
    answers: ids.map((item, index) => ({
      question_id: item.id,
      selected: index === 0 && answerOption ? [answerOption] : [],
      free_text: index === 0 ? answerText.trim() : "",
    })),
  });
}

/** agent_card 记录对应、且仍在等待的卡片；没有时返回 null。卡片镜像只读，不转交。 */
export function waitingCardOf(
  question: KnownThreadQuestion,
  state: CardWaitState = useChatStore.getState(),
): { threadId: string; cardId: string; segment: ChatSegment } | null {
  if (question.source_kind !== THREAD_QUESTION_SOURCE_KIND.AGENT_CARD) return null;
  if (isMirrorQuestion(question)) return null;
  const cardId = questionViaCardId(question);
  if (!cardId) return null;
  const threadId = question.source_thread_id;
  if (!isCardWaiting(state, threadId, cardId)) return null;
  const segment = cardSegment(state, threadId, cardId);
  return segment ? { threadId, cardId, segment } : null;
}

/**
 * 表里答完之后把答案交给卡片（调用方须已成功调用 answer 命令）。`answeredAt` 是 answer 命令
 * 发出的时刻：超过宿主的转交窗口就放弃，避免与宿主到期回传重复送达。
 */
export async function handOffToCard(
  card: { threadId: string; cardId: string; segment: ChatSegment },
  answerOption: string | null,
  answerText: string,
  answeredAt: number,
): Promise<boolean> {
  if (Date.now() - answeredAt >= QUESTION_CARD_HANDOFF_MS) return false;
  // 卡片可能在 answer 命令往返期间被作答或失效：再确认一次。
  if (!isCardWaiting(useChatStore.getState(), card.threadId, card.cardId)) return false;
  try {
    await useChatStore
      .getState()
      .submitQuestionAnswer(
        card.cardId,
        cardAnswerJson(card.segment, answerOption, answerText),
        card.threadId,
      );
    return true;
  } catch (err) {
    logger.warn(`问题表答案转交提问卡失败: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}
