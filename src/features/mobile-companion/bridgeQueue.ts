/**
 * 手机随行：预发送队列（docs/手机随行配对方案.md §6.19）。
 *
 * - `queue.insert {conversation_id, id}`：与桌面队列里的「插入」相同——停止当前这一轮并马上发出这一条；
 *   对话空闲时直接发出。
 * - `queue.edit {conversation_id, id, text}`：改这一条的正文。
 * - `queue.remove {conversation_id, id}`：删掉这一条。
 * - 「插话中」的项已交给 sidecar、撤不回，edit / remove 回 `rejected`（与桌面锁定一致）。
 *
 * 桌面的自动发出由打开着的对话标签（`useQueuedMessages`）驱动；手机上的对话在桌面上常常没打开，
 * 这里补一个兜底：一轮正常结束后稍等片刻，标签没接手（仍空闲、队列没动）就由这里发出队首。
 */
import type { MobileAck } from "../../api/mobile";
import { useChatStore } from "../../stores/chatStore";
import {
  resolveThreadModelKey,
  resolveThreadThinking,
  useModelStore,
} from "../../stores/modelStore";
import { resolveThreadEffort } from "../../stores/threadEffort";
import { useQueuedMessageStore } from "../../stores/queuedMessageStore";
import { logger } from "../../platform/log";
import { withPluginBindings } from "../plugin-workspace/agentBindings";
import { ACK, DEFAULT_CHAT_MODE, fail, str, type Body } from "./bridgeAck";
import { skillsIn } from "./bridgeCapabilities";
import { applySendSetting, type SendSetting } from "./bridgeModels";
import {
  attachFiles,
  composeContent,
  sentAck,
  type Attached,
  type parseSend,
  type SendExtras,
} from "./bridgeSend";
import { FILE_MARKER_GLOBAL_RE, findThread, queuedFor } from "./bridgeView";

export const QUEUE_TYPES = new Set(["queue.insert", "queue.edit", "queue.remove"]);

/** 给打开着的桌面标签先接手的时间。 */
export const FALLBACK_DELAY_MS = 1500;
const MAX_EDIT_CHARS = 20_000;
/** 拒绝改 / 删「插话中」项的原因码：正文已交给 sidecar，没有撤回接口。 */
export const STEERING_LOCKED_REASON = "steering_locked";
const STEER_LOCKED_TYPES = new Set(["queue.edit", "queue.remove"]);

/** 插入：已请求停止，等这一轮真正结束再发的那一条。 */
const forced = new Map<string, string>();
const wasStreaming = new Map<string, boolean>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();

function idle(threadId: string): boolean {
  const chat = useChatStore.getState();
  return !chat.streamingByThread[threadId] && !chat.modeTransitioningByThread?.[threadId];
}

function sendQueued(threadId: string, id?: string): boolean {
  if (!idle(threadId)) return false;
  const item = useQueuedMessageStore.getState().take(threadId, id);
  if (!item) return false;
  void useChatStore.getState().sendMessage(withPluginBindings(item.options));
  return true;
}

function fallback(threadId: string): void {
  clearTimeout(timers.get(threadId));
  timers.set(
    threadId,
    setTimeout(() => {
      timers.delete(threadId);
      const queue = useQueuedMessageStore.getState();
      if (queue.pausedByThread[threadId] || queue.restoredByThread[threadId]) return;
      sendQueued(threadId);
    }, FALLBACK_DELAY_MS),
  );
}

/** 订阅对话流式状态：捕捉「流式 → 空闲」这一跳。 */
export function watchQueues(): () => void {
  const unsubscribe = useChatStore.subscribe((state) => {
    const queues = useQueuedMessageStore.getState().queueByThread;
    for (const threadId of new Set([...wasStreaming.keys(), ...Object.keys(queues)])) {
      const streaming = Boolean(state.streamingByThread[threadId]);
      const before = wasStreaming.get(threadId) ?? false;
      wasStreaming.set(threadId, streaming);
      if (streaming || !before) continue;
      const forcedId = forced.get(threadId);
      forced.delete(threadId);
      if (forcedId && sendQueued(threadId, forcedId)) continue;
      if (state.errorNoticeByThread[threadId]) continue;
      if ((queues[threadId] ?? []).length > 0) fallback(threadId);
    }
    for (const threadId of wasStreaming.keys()) {
      if (!state.streamingByThread[threadId] && !(queues[threadId] ?? []).length) {
        wasStreaming.delete(threadId);
      }
    }
  });
  return () => {
    unsubscribe();
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    forced.clear();
    wasStreaming.clear();
  };
}

function target(body: Body): { threadId: string; id: string } | MobileAck {
  const threadId = str(body.conversation_id);
  const id = str(body.id);
  if (!threadId || !id) return fail(ACK.BAD_REQUEST);
  if (!findThread(threadId)) return fail(ACK.NOT_FOUND);
  const queue = useQueuedMessageStore.getState().queueByThread[threadId] ?? [];
  if (!queue.some((item) => item.id === id)) return fail(ACK.NOT_FOUND, "queued message not found");
  return { threadId, id };
}

const done = (threadId: string): MobileAck => ({
  ok: true,
  body: { conversation_id: threadId, queued: queuedFor(threadId) ?? [] },
});

export async function handleQueue(type: string, body: Body): Promise<MobileAck> {
  const picked = target(body);
  if ("ok" in picked) return picked;
  const { threadId, id } = picked;
  const queue = useQueuedMessageStore.getState();
  if (STEER_LOCKED_TYPES.has(type) && queue.steeringByThread[threadId]?.[id]) {
    return fail(ACK.REJECTED, STEERING_LOCKED_REASON);
  }
  switch (type) {
    case "queue.edit": {
      const text = typeof body.text === "string" ? body.text.trim() : "";
      if (!text || text.length > MAX_EDIT_CHARS) return fail(ACK.BAD_REQUEST);
      // 手机看不到附件标记（见 queuedFor）：原来的附件保留在正文前面。
      const old = (queue.queueByThread[threadId] ?? []).find((item) => item.id === id);
      const markers = old?.options.content.match(FILE_MARKER_GLOBAL_RE) ?? [];
      queue.updateContent(threadId, id, [...markers, text].join(" "));
      return done(threadId);
    }
    case "queue.remove":
      queue.remove(threadId, id);
      return done(threadId);
    case "queue.insert": {
      if (idle(threadId)) {
        if (!sendQueued(threadId, id))
          return fail(ACK.REJECTED, "desktop did not accept the message");
        return done(threadId);
      }
      // 与桌面「插入」相同：中止这一轮，结束后马上发这一条（中止会让队列其余的停住）。
      forced.set(threadId, id);
      wasStreaming.set(threadId, true);
      useChatStore.getState().stopStreaming(threadId, "user_insert");
      return done(threadId);
    }
    default:
      return fail(ACK.BAD_REQUEST, "unsupported");
  }
}

type Parsed = Exclude<ReturnType<typeof parseSend>, MobileAck>;

/** 去重记录与推送由桥本体管：登记 / 撤销 client_msg_id，排上后立即推一次。 */
export type QueueHooks = { remember: () => void; forget: () => void; queued: () => void };

/** 回答中发来的消息排进桌面的预发送队列；回执带 `queued: true`。中途换模式要等这一轮结束。 */
export async function queueWhileBusy(
  threadId: string,
  body: Body,
  parsed: Parsed,
  setting: SendSetting,
  hooks: QueueHooks,
): Promise<MobileAck> {
  const current = useChatStore.getState().modeByThread[threadId] || DEFAULT_CHAT_MODE;
  if (setting.mode && setting.mode !== current) {
    return fail(ACK.BUSY, "switch mode after this turn ends");
  }
  hooks.remember();
  const refused = await applySendSetting(threadId, { ...setting, mode: undefined });
  if (refused) {
    hooks.forget();
    return refused;
  }
  const turn = await buildTurn(threadId, body, parsed);
  if ("ok" in turn) {
    hooks.forget();
    return turn;
  }
  queueTurn(threadId, turn.content, turn.extras);
  hooks.queued();
  return sentAck(threadId, parsed.quotes, { queued: true });
}

export function resetQueueForTest(): void {
  for (const timer of timers.values()) clearTimeout(timer);
  timers.clear();
  forced.clear();
  wasStreaming.clear();
}

/**
 * 对话还在回答时手机发来的消息：与桌面输入框在回答中按回车相同，排进预发送队列，
 * 上一轮正常结束后按顺序发出（桌面输入框上方能看到、能改、能删）。
 */
export function queueTurn(threadId: string, text: string, extras: SendExtras = {}): void {
  const chat = useChatStore.getState();
  const models = useModelStore.getState();
  const modelKey = resolveThreadModelKey(models, threadId);
  useQueuedMessageStore.getState().enqueue(threadId, {
    threadId,
    content: text,
    modelKey,
    chatMode: chat.modeByThread[threadId] || DEFAULT_CHAT_MODE,
    enableThinking: resolveThreadThinking(models, threadId),
    reasoningEffort: resolveThreadEffort(models, threadId, modelKey) ?? undefined,
    imageAttachments: extras.imageAttachments?.length ? extras.imageAttachments : undefined,
    explicitSkills: extras.explicitSkills?.length ? extras.explicitSkills : undefined,
  });
}

/** message.send 的正文与附带项：附件落盘、标记就位、点选的技能；附件落盘失败回 `internal`。 */
export async function buildTurn(
  threadId: string,
  body: Body,
  parsed: { text: string; quote: string; hasFiles: boolean },
): Promise<{ content: string; extras: SendExtras } | MobileAck> {
  let attached: Attached = { markers: [], byId: new Map(), images: [] };
  if (parsed.hasFiles) {
    try {
      attached = await attachFiles(threadId, body.attachments);
    } catch (error) {
      logger.warn("[mobile] attach files failed", error);
      return fail(ACK.INTERNAL, "could not attach the files");
    }
  }
  return {
    content: composeContent(parsed.text, parsed.quote, attached),
    extras: {
      imageAttachments: attached.images,
      explicitSkills: await skillsIn(parsed.text, body.skills),
    },
  };
}
