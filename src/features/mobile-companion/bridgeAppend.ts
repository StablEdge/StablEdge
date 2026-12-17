/**
 * 流式增量（docs/手机随行配对方案.md §6.10 `conversation.append`）：对话在跑、有手机打开着时，
 * 最后一条 Agent 回复只是在末尾变长了，就只发新增的那段；其余变化仍整窗推 `conversation.messages`。
 *
 * `from` 按 Unicode 码点计（手机 `unicodeScalars.count`），与 `thinking.chars` 一致。
 */
import type { ChatSegment } from "../../entities/chat/types";
import { chartTextForSurface } from "../chat/chart/chartFallbackText";
import { isBusy } from "./bridgeView";
import { isViewed } from "./bridgeThinking";
import { TEXT_LIMIT, isAssistantText, isUserMessage, type MobileMessage } from "./snapshot";

/** 增量检查的间隔；整窗与其余推送仍是 500ms。 */
export const APPEND_MS = 200;
/** 单次增量的字节上限，超了改推整窗。 */
export const APPEND_MAX_BYTES = 16 * 1024;

export type AppendBody = { message_id: string; from: number; text: string };

/** 对话 → 手机手里最后一条消息（最近一次整窗或增量之后）。 */
const lastSent = new Map<string, { id: string; text: string }>();
/** 对话 → 最近一次整窗推送的序号：只认最新一次的送达结果。 */
const windowSeq = new Map<string, number>();
/** 上次检查时还在跑的对话：停下时补推一次整窗对账。 */
const running = new Set<string>();

const codePoints = (text: string) => [...text].length;

/** 整窗推出后记下最后一条：只有没被截断的 Agent 回复才可能接着增量。 */
export function rememberWindow(threadId: string, messages: readonly MobileMessage[]): void {
  const last = messages[messages.length - 1];
  if (!last || last.is_user || last.truncated || last.kind) lastSent.delete(threadId);
  else lastSent.set(threadId, { id: last.id, text: last.text });
}

/**
 * 整窗 / 整轮推出去、至少一台真收到了才 {@link rememberWindow}。推的路上先忘掉，这期间不发增量；
 * 都没送达就一直忘着，下次变化改推整窗，免得 `conversation.append` 以手机没收到的消息为基准。
 */
export function rememberWhenDelivered(
  threadId: string,
  messages: readonly MobileMessage[],
  sends: readonly Promise<number>[],
): void {
  const seq = (windowSeq.get(threadId) ?? 0) + 1;
  windowSeq.set(threadId, seq);
  lastSent.delete(threadId);
  void Promise.all(sends).then((counts) => {
    if (windowSeq.get(threadId) === seq && counts.some((count) => count > 0)) {
      rememberWindow(threadId, messages);
    }
  });
}

/** segments 里最后一条会进消息窗口的段。 */
function lastMessageSegment(segments: readonly ChatSegment[]): ChatSegment | undefined {
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const segment = segments[i];
    if (isUserMessage(segment) || isAssistantText(segment)) return segment;
  }
  return undefined;
}

/**
 * 这条对话现在能否只发增量：在跑、有人在看、最后一条还是上次那条 Agent 回复、新正文以旧正文
 * 开头且没超上限、增量不大。能就返回帧体并更新记录；不能返回 null（调用方推整窗）。
 */
export function appendFor(
  threadId: string,
  segments: readonly ChatSegment[] | undefined,
): AppendBody | null {
  if (!isBusy(threadId) || !isViewed(threadId)) return null;
  const sent = lastSent.get(threadId);
  const segment = segments && lastMessageSegment(segments);
  if (!sent || !segment || segment.id !== sent.id || segment.segType === "user") return null;
  // 与整窗同一口径（`splitMessage`）：图表块闭合后换成表格，不再是前缀延长，自然改推整窗。
  const text = chartTextForSurface(segment.content.trim(), "mobile");
  if (text.length > TEXT_LIMIT || !text.startsWith(sent.text) || text === sent.text) return null;
  const added = text.slice(sent.text.length);
  if (new TextEncoder().encode(added).length > APPEND_MAX_BYTES) return null;
  lastSent.set(threadId, { id: sent.id, text });
  return { message_id: sent.id, from: codePoints(sent.text), text: added };
}

let tickTimer: ReturnType<typeof setTimeout> | null = null;

/** `APPEND_MS` 后跑一次 `tick`；已经排着就不再排。 */
export function scheduleAppendTick(tick: () => void): void {
  if (tickTimer) return;
  tickTimer = setTimeout(() => {
    tickTimer = null;
    tick();
  }, APPEND_MS);
}

export function cancelAppendTick(): void {
  if (tickTimer) clearTimeout(tickTimer);
  tickTimer = null;
}

/** 记下在跑的对话；返回 true 表示它刚停下（该补推一次整窗）。 */
export function runEnded(threadId: string): boolean {
  if (isBusy(threadId)) {
    running.add(threadId);
    return false;
  }
  return running.delete(threadId);
}

export function resetAppendForTest(): void {
  lastSent.clear();
  windowSeq.clear();
  running.clear();
  cancelAppendTick();
}
