/**
 * 思考内容（docs/手机随行配对方案.md §6.9）：
 * - `message.thinking`：按需拉一条回复的思考全文（UTF-8 不超过 16 KiB，从开头截）；
 * - `phase.tail`：运行中、阶段是 thinking 时，正在思考的最后约 300 字。只发给打开着这个对话
 *   （发过 `conversation.open`）的手机，同一对话 1 秒最多变一次。
 */
import type { MobileAck } from "../../api/mobile";
import type { ChatSegment } from "../../entities/chat/types";
import { useChatStore } from "../../stores/chatStore";
import { ACK, fail, str, type Body } from "./bridgeAck";
import { PHASE_MIN_INTERVAL_MS } from "./bridgePhase";
import { findThread, segmentsOf } from "./bridgeView";
import { thinkingRunText } from "./processItems";
import { thinkingByMessage, type MobileConversation } from "./snapshot";

export const THINKING_MAX_BYTES = 16 * 1024;
export const TAIL_CHARS = 300;

// ── message.thinking ─────────────────────────────────────────

/** 按 UTF-8 字节从开头截，不切断字符。 */
export function clipUtf8(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const encoder = new TextEncoder();
  if (encoder.encode(text).length <= maxBytes) return { text, truncated: false };
  let bytes = 0;
  let end = 0;
  for (const char of text) {
    const size = encoder.encode(char).length;
    if (bytes + size > maxBytes) break;
    bytes += size;
    end += char.length;
  }
  return { text: text.slice(0, end), truncated: true };
}

export async function handleThinking(body: Body): Promise<MobileAck> {
  const threadId = str(body.conversation_id);
  const messageId = str(body.message_id);
  if (!threadId || !messageId) return fail(ACK.BAD_REQUEST, "missing_id");
  if (!findThread(threadId)) return fail(ACK.NOT_FOUND);
  await useChatStore.getState().ensureThreadHydrated(threadId);
  const segments = segmentsOf(threadId) ?? [];
  if (!segments.some((segment) => segment.id === messageId)) return fail(ACK.NOT_FOUND);
  // message_id 可以是 Agent 回复（它之前的全部思考），也可以是思考条目（只这一段）。
  const text =
    thinkingByMessage(segments).get(messageId) ?? thinkingRunText(segments, messageId) ?? "";
  return { ok: true, body: clipUtf8(text, THINKING_MAX_BYTES) };
}

// ── phase.tail ───────────────────────────────────────────────

/** 正在进行的那段思考（尾部连续的 thinking 段）的最后 `TAIL_CHARS` 字；尾部不是思考时为 null。 */
export function thinkingTail(segments: readonly ChatSegment[] | undefined): string | null {
  const list = segments ?? [];
  let text = "";
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const segment = list[i];
    if (segment.segType === "thinking_blocks") continue;
    if (segment.segType !== "thinking") break;
    text = segment.content + text;
  }
  // 与桌面 ThinkingTailPreview 一样去掉 Markdown 记号，按纯文本显示。
  const plain = text.replace(/\*\*|`+|^#{1,6}\s+/gm, "").trim();
  if (!plain) return null;
  const chars = [...plain];
  return chars.length > TAIL_CHARS ? chars.slice(-TAIL_CHARS).join("").trimStart() : plain;
}

/** device_id → 最近一次 `conversation.open` 的对话。 */
const viewing = new Map<string, string>();
/** 对话 → 上次发给观看者的 tail 与时间。 */
const sentTail = new Map<string, { tail: string | null; at: number }>();
let tailHeld = false;

export function setViewing(deviceId: string, threadId: string): void {
  viewing.set(deviceId, threadId);
}

/** `conversation.close`：手机离开了这个对话页，不再给它发 tail。打开的已是别的对话时不动。 */
export function clearViewing(deviceId: string, threadId: string): void {
  if (viewing.get(deviceId) === threadId) viewing.delete(deviceId);
}

/** 有在线手机正打开着这个对话（调用方保证 viewing 已按在线名单修剪）。 */
export function isViewed(threadId: string): boolean {
  for (const id of viewing.values()) if (id === threadId) return true;
  return false;
}

/** 在线、正打开着这个对话的设备（分页与否都算）。 */
export function viewersOf(threadId: string, online: ReadonlySet<string>): string[] {
  return [...viewing]
    .filter(([deviceId, viewed]) => viewed === threadId && online.has(deviceId))
    .map(([deviceId]) => deviceId);
}

export function pruneViewing(online: ReadonlySet<string>): void {
  for (const deviceId of viewing.keys()) if (!online.has(deviceId)) viewing.delete(deviceId);
}

/** 本轮有被限流压住的 tail：桥据此再排一次 flush。读取后清零。 */
export function takeTailHeld(): boolean {
  const value = tailHeld;
  tailHeld = false;
  return value;
}

function gatedTail(threadId: string, next: string | null, now: number): string | null {
  const last = sentTail.get(threadId);
  if (last && last.tail === next) return next;
  // 思考结束（null）不压；内容变化 1 秒最多一次。
  if (last && next !== null && last.tail !== null && now - last.at < PHASE_MIN_INTERVAL_MS) {
    tailHeld = true;
    return last.tail;
  }
  sentTail.set(threadId, { tail: next, at: now });
  return next;
}

export type DeltaTarget = { deviceId: string | null; conversation: MobileConversation };

/**
 * 一条对话的 `conversation.delta` 发给谁、发什么。没人在看：摘要变了就广播。有人在看：
 * 看的手机拿带 tail 的版本（tail 变了也发），其余在线手机只在摘要变了时拿不带 tail 的版本。
 */
export function deltaTargets(
  conversation: MobileConversation,
  changed: boolean,
  online: ReadonlySet<string>,
  now = Date.now(),
): DeltaTarget[] {
  const watchers = viewersOf(conversation.id, online);
  if (watchers.length === 0) {
    sentTail.delete(conversation.id);
    return changed ? [{ deviceId: null, conversation }] : [];
  }
  const raw =
    conversation.phase?.kind === "thinking" ? thinkingTail(segmentsOf(conversation.id)) : null;
  const before = sentTail.get(conversation.id)?.tail ?? null;
  const tail = gatedTail(conversation.id, raw, now);
  const withTail =
    tail && conversation.phase
      ? { ...conversation, phase: { ...conversation.phase, tail } }
      : conversation;
  const targets: DeltaTarget[] = [];
  if (changed) {
    for (const deviceId of online) {
      if (!watchers.includes(deviceId)) targets.push({ deviceId, conversation });
    }
  }
  if (changed || tail !== before) {
    for (const deviceId of watchers) targets.push({ deviceId, conversation: withTail });
  }
  return targets;
}

export function resetThinkingForTest(): void {
  viewing.clear();
  sentTail.clear();
  tailHeld = false;
}
