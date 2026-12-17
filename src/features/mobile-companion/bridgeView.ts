/**
 * 手机随行桥的「读」一侧：从 chatStore 等桌面状态拼出推给手机的视图（对话摘要、待处理项、消息）。
 * 只读不写、不持有桥的状态，推送与增量在 mobileBridge.ts。
 */
import { useChatStore } from "../../stores/chatStore";
import { useQueuedMessageStore } from "../../stores/queuedMessageStore";
import { useSidebarFolderStore } from "../chat/sidebarFolders/sidebarFolderStore";
import type { ChatSegment, Thread } from "../../entities/chat/types";
import { activityOf } from "./bridgeActivity";
import { pruneReleased, timedNeedsOf, type TimedNeed } from "./bridgeTimeout";
import { currentDecisionNeeds } from "./bridgeDecisions";
import { artifactsSummary, type ArtifactsSummary } from "./bridgeArtifacts";
import { resumableOf, type MobileResumable } from "./resumable";
import { conversationSetting } from "./bridgeModels";
import { gatePhase, phaseOf } from "./bridgePhase";
import { safetySummaryOf, type ThreadSafetySummary } from "../thread-safety/safetySummary";
import {
  CONVERSATIONS_BYTE_BUDGET,
  NEEDS_BYTE_BUDGET,
  fitInOrder,
  jsonBytes,
  messageWindow,
  pickConversations,
  summarizeConversation,
  type MobileConversation,
  type MobileNeed,
} from "./snapshot";

export function segmentsOf(threadId: string): readonly ChatSegment[] | undefined {
  const chat = useChatStore.getState();
  return chat.segmentsByThread[threadId] ?? chat.renderPagesByThread[threadId]?.segments;
}

export function findThread(threadId: string): Thread | undefined {
  return useChatStore.getState().threads.find((thread) => thread.id === threadId);
}

export function isBusy(threadId: string): boolean {
  const chat = useChatStore.getState();
  return Boolean(chat.streamingByThread[threadId] || chat.modeTransitioningByThread?.[threadId]);
}

/** 对话所在分组：归属指向的分组必须还在这条对话的项目里，否则按未分组（与侧栏渲染一致）。 */
export function folderIdOf(thread: Thread): string | null {
  if (!thread.workspaceUuid) return null;
  const store = useSidebarFolderStore.getState();
  const folderId = store.folderIdByThread[thread.id];
  if (!folderId) return null;
  const folders = store.foldersByWorkspace[thread.workspaceUuid] ?? [];
  return folders.some((folder) => folder.id === folderId) ? folderId : null;
}

/** 摘要里 §6.15 / §6.16 的字段；没有时缺省（省字节）。 */
export type BridgeConversation = MobileConversation &
  ThreadSafetySummary & {
    artifacts?: ArtifactsSummary;
    resumable?: MobileResumable;
    /** 预发送队列（桌面输入框上方那几条），按发出顺序；空时缺省。 */
    queued?: QueuedItem[];
  };

export type QueuedItem = { id: string; text: string };

/** 只带前 5 条、每条前 200 字，控制摘要大小。 */
const QUEUED_MAX_ITEMS = 5;
const QUEUED_MAX_CHARS = 200;

export function queuedFor(threadId: string): QueuedItem[] | null {
  const queue = useQueuedMessageStore.getState().queueByThread[threadId] ?? [];
  if (queue.length === 0) return null;
  return queue.slice(0, QUEUED_MAX_ITEMS).map((item) => ({
    id: item.id,
    text: withoutFileMarkers(item.options.content).slice(0, QUEUED_MAX_CHARS),
  }));
}

/** 附件标记 `<file:id|name|path>`（名字 / 路径可含空格）。 */
export const FILE_MARKER_GLOBAL_RE = /<file:[^|<>]+\|[^|<>]+\|[^<>]*>/g;

/** 手机上显示的排队正文：去掉附件标记，附件不在手机上编辑。 */
export function withoutFileMarkers(content: string): string {
  return content
    .replace(FILE_MARKER_GLOBAL_RE, "")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

export function resumableFor(threadId: string): MobileResumable | null {
  const chat = useChatStore.getState();
  return resumableOf({
    segments: segmentsOf(threadId),
    streaming: Boolean(chat.streamingByThread[threadId]),
    retryableError: Boolean(chat.errorNoticeByThread[threadId]?.decision.canRetry),
  });
}

export function summaryOf(thread: Thread): BridgeConversation {
  const chat = useChatStore.getState();
  const segments = segmentsOf(thread.id);
  const summary = summarizeConversation({
    thread,
    segments,
    streaming: Boolean(chat.streamingByThread[thread.id]),
    statusText: chat.statusTextByThread[thread.id],
    failed: Boolean(chat.errorNoticeByThread[thread.id]),
    setting: conversationSetting(thread.id),
  });
  const phase = gatePhase(
    thread.id,
    phaseOf(segments, Boolean(chat.streamingByThread[thread.id]), summary.waiting),
  );
  return {
    ...summary,
    is_pinned: Boolean(thread.isPinned),
    folder_id: folderIdOf(thread),
    phase,
    activity: activityOf(thread.id, segments),
    ...safetySummaryOf(thread.id),
    ...optional("artifacts", artifactsSummary(thread.id)),
    ...optional("resumable", resumableFor(thread.id)),
    ...optional("queued", queuedFor(thread.id)),
  };
}

function optional<K extends string, V>(key: K, value: V | null | undefined): { [P in K]?: V } {
  return value == null ? {} : ({ [key]: value } as { [P in K]?: V });
}

export type BridgeView = {
  conversations: MobileConversation[];
  /** 审批 / 提问（带限时字段）在前，待确定（`d:`，不限时）在后，已裁到字节预算内。 */
  needs: Array<TimedNeed | MobileNeed>;
  /** 因字节预算没带上的待处理项数。 */
  needs_dropped: number;
};

export function currentView(): BridgeView {
  const chat = useChatStore.getState();
  const needs: TimedNeed[] = [];
  const needThreads = new Set<string>();
  for (const thread of chat.threads) {
    const open = timedNeedsOf(thread, segmentsOf(thread.id));
    if (open.length > 0) needThreads.add(thread.id);
    needs.push(...open);
  }
  pruneReleased(new Set(needs.map((need) => need.id)));
  const decisions = currentDecisionNeeds(new Set(needs.map((need) => need.id)));
  // 待确定挂在主对话上：保证手机能从这条待处理项点进对话。
  for (const decision of decisions) needThreads.add(decision.conversation_id);
  const picked = pickConversations(
    chat.threads,
    (thread) =>
      needThreads.has(thread.id) ||
      Boolean(chat.streamingByThread[thread.id]) ||
      Boolean(thread.isPinned),
  );
  // 按字节预算裁：运行中 / 等待中的对话一律保留，其余按最近更新放到装满为止。
  const keep = (item: MobileConversation) => item.status === "running" || item.waiting;
  const conversations = fitInOrder(picked.map(summaryOf), CONVERSATIONS_BYTE_BUDGET, keep);
  // 必留的对话本身就超预算（多个运行中、各带长待办）：从后往前去掉 activity（手机按「无 activity」显示），保证单帧不超限。
  for (let i = conversations.length - 1; i >= 0; i -= 1) {
    if (jsonBytes(conversations) <= CONVERSATIONS_BYTE_BUDGET) break;
    const { activity: _activity, ...rest } = conversations[i];
    conversations[i] = rest;
  }
  const all: Array<TimedNeed | MobileNeed> = [...needs, ...decisions];
  const fitted = fitInOrder(all, NEEDS_BYTE_BUDGET);
  return { conversations, needs: fitted, needs_dropped: all.length - fitted.length };
}

/** 消息列表的指纹：变了才重推 `conversation.messages`。 */
export function messagesKey(threadId: string): string {
  const { messages } = messageWindow(segmentsOf(threadId));
  const last = messages[messages.length - 1];
  // 工具从「进行中」变成结束（可能不是最后一条，并行调用）、提问被回答或失效，也要整窗重推。
  const states = messages
    .map((item) =>
      item.kind === "tool"
        ? (item.status ?? "")[0]
        : item.kind === "question"
          ? (item.question?.state ?? "")[0]
          : "",
    )
    .join("");
  return `${messages.length}:${last?.id ?? ""}:${last?.text.length ?? 0}:${states}`;
}
