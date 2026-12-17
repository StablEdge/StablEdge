/**
 * 负责人这一轮还在跑时，用户在办公室群聊里说的话。
 *
 * 先经宿主 `team_lead_message` 交给负责人，他在 `team_wait` 里收到；这一轮已经不在等
 * （或是只 @ 一个成员的轮次）就排着。这一轮结束时，排着的和没被负责人收到的话合成一条照常发出。
 * 共享的聊天 store 不支持流式中再发，所以排队只在办公室这里做。
 */
import { create } from "zustand";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { buildRenderTurns } from "../../stores/renderTurns";
import { useChatStore } from "../../stores/chatStore";
import { relayedTexts } from "./officeEvents";

export interface PendingMessage {
  id: string;
  text: string;
  /** 负责人这一轮收下了；`false` 表示排着等这一轮结束。 */
  relayed: boolean;
  at: number;
}

interface RelayState {
  pendingByThread: Record<string, PendingMessage[]>;
}

export const useOfficeRelayStore = create<RelayState>()(() => ({ pendingByThread: {} }));

const senders = new Map<string, (text: string) => void>();
let nextId = 0;
let unsubscribe: (() => void) | null = null;

function setPending(threadId: string, update: (items: PendingMessage[]) => PendingMessage[]) {
  useOfficeRelayStore.setState((state) => ({
    pendingByThread: {
      ...state.pendingByThread,
      [threadId]: update(state.pendingByThread[threadId] ?? []),
    },
  }));
}

/** 已收下的话里，哪些还没出现在负责人的 `team_wait` 结果里。 */
export function undelivered(pending: PendingMessage[], delivered: string[]): PendingMessage[] {
  const left = [...delivered];
  return pending.filter((item) => {
    if (!item.relayed) return true;
    const index = left.indexOf(item.text);
    if (index < 0) return true;
    left.splice(index, 1);
    return false;
  });
}

function flush(threadId: string): void {
  const chat = useChatStore.getState();
  if (chat.streamingByThread[threadId]) return;
  const pending = useOfficeRelayStore.getState().pendingByThread[threadId] ?? [];
  if (pending.length === 0) return;
  const delivered = relayedTexts(buildRenderTurns(chat.segmentsByThread[threadId] ?? []));
  const left = undelivered(pending, delivered);
  setPending(threadId, () => []);
  const send = senders.get(threadId);
  if (left.length > 0 && send) send(left.map((item) => item.text).join("\n\n"));
}

function watchStreams(): void {
  if (unsubscribe) return;
  unsubscribe = useChatStore.subscribe((state, previous) => {
    if (state.streamingByThread === previous.streamingByThread) return;
    for (const threadId of Object.keys(useOfficeRelayStore.getState().pendingByThread)) {
      if (previous.streamingByThread[threadId] && !state.streamingByThread[threadId])
        flush(threadId);
    }
  });
}

/** 负责人忙的时候发言；`send` 是这一轮结束后照常发送的入口。 */
export async function relayToLead(
  threadId: string,
  text: string,
  send: (text: string) => void,
): Promise<void> {
  senders.set(threadId, send);
  watchStreams();
  const id = `relay-${++nextId}`;
  setPending(threadId, (items) => [...items, { id, text, relayed: false, at: Date.now() }]);
  let accepted = false;
  try {
    accepted = await invokeCmd(CMD.TEAM_LEAD_MESSAGE, { threadId, text });
  } catch (error) {
    logger.warn("office relay failed:", error);
  }
  if (accepted) {
    setPending(threadId, (items) =>
      items.map((item) => (item.id === id ? { ...item, relayed: true } : item)),
    );
  }
  flush(threadId);
}
