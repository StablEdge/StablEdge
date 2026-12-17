import type { PeerMessageView } from "../../generated/commands";
import { findSegmentById } from "../../entities/chat/segmentLookup";
import { useChatStore } from "../../stores/chatStore";
import { THREAD_SWITCH_REASON } from "../../stores/chatActions/threadSwitchLog";
import { isReservedSender } from "./reservedSender";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

function isPeerMessageView(value: unknown): value is PeerMessageView {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    typeof value.from_thread_id === "string" &&
    typeof value.body === "string" &&
    (value.in_reply_to === null ||
      value.in_reply_to === undefined ||
      typeof value.in_reply_to === "string")
  );
}

/** 从用户段 metadata 读出来信列表；不是来信轮或形状不对时返回空数组。 */
export function readPeerMessages(metadata: unknown): PeerMessageView[] {
  return isRecord(metadata) ? toPeerMessages(metadata.peerMessages) : [];
}

/** 把 `metadata.peerMessages` 原值缩窄成来信列表。 */
export function toPeerMessages(raw: unknown): PeerMessageView[] {
  return Array.isArray(raw) ? raw.filter(isPeerMessageView) : [];
}

/** 行首的 Markdown 块标记（标题 / 列表 / 引用 / 有序列表），预览里去掉。 */
const MARKDOWN_LINE_PREFIX = /^\s*(#{1,6}\s+|[-*+]\s+|>\s*|\d+\.\s+)/;

/** 来信收起时的预览：正文第一行非空文字。 */
export function peerPreview(body: string): string {
  const line = body.split("\n").find((value) => value.trim().length > 0) ?? "";
  return line.replace(MARKDOWN_LINE_PREFIX, "").trim();
}

/**
 * 按用户段 id 取它的 `metadata.peerMessages` 原值（引用稳定，选择器不会每次产生新对象）。
 * 渲染页可能只水合了一页，先查渲染页再查完整段列表。
 */
export function usePeerMessagesRaw(
  threadId: string | null | undefined,
  segmentId: string | undefined,
): unknown {
  return useSegmentMetadataField(threadId, segmentId, "peerMessages");
}

/** 按段 id 取 `metadata[field]` 原值（引用稳定）；来信、问题表回答等系统轮的气泡共用。 */
export function useSegmentMetadataField(
  threadId: string | null | undefined,
  segmentId: string | undefined,
  field: string,
): unknown {
  return useChatStore((state) => {
    if (!threadId || !segmentId) return undefined;
    // 每次 store 更新都会重跑：按下标提示查找，不整条对话 find（见 segmentLookup）。
    const segment =
      findSegmentById(state.renderPagesByThread?.[threadId]?.segments, segmentId) ??
      findSegmentById(state.segmentsByThread?.[threadId], segmentId);
    const metadata: unknown = segment?.metadata;
    return isRecord(metadata) ? metadata[field] : undefined;
  });
}

/**
 * 切到某条对话；本窗口列表里没有时先重拉（可能刚由别处创建）。跨窗口交接由 `switchThread` 负责。
 * 宿主保留的发件方不是对话，直接忽略。
 */
export async function openPeerThread(threadId: string): Promise<void> {
  if (isReservedSender(threadId)) return;
  const chat = useChatStore.getState();
  if (!chat.threads.some((thread) => thread.id === threadId)) {
    await chat.refreshThreadList();
  }
  useChatStore.getState().switchThread(threadId, THREAD_SWITCH_REASON.PEER_LINK);
}
