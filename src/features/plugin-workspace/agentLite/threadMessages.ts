/**
 * `agent.lite.threads.get`（契约 §3.3、§10 第 6 条）：读本插件建的对话里的消息文本。
 *
 * - 只能读本插件建的对话，读别的返回 `PLUGIN_WORKSPACE_PERMISSION_DENIED`；是本插件建的但已被
 *   用户删掉返回 `PLUGIN_AGENT_LITE_THREAD_NOT_FOUND`。
 * - 只给用户消息和 Agent 的回复正文：不给思考、工具参数和结果、隐藏段，也不给系统代发的用户段
 *   （子代理结果、定时唤醒之类，内容相当于工具结果）。
 * - `messages` 从旧到新；`before` 是上一页最早一条的 id，取比它更早的一页。
 * - 对话的消息已完整在内存里（发过消息的对话都是）就读内存：刚结束的一轮可能还没落库。
 *   否则从库里一页页往前翻，不动 chat store。
 */
import type { ChatSegment } from "../../../entities/chat/historyTypes";
import { PLUGIN_WORKSPACE_ERROR } from "../../../generated/pluginWorkspaceProtocol";
import { loadPage } from "../../../stores/chatActions/threadLoadAction";
import { isThreadHydrated } from "../../../stores/chatHydrationGate";
import { useChatStore } from "../../../stores/chatStore";
import {
  isThreadOwnedBy,
  PLUGIN_AGENT_LITE_ERROR_KIND,
  PluginAgentLiteError,
} from "../../plugin-agent-lite";
import { bridgeError } from "../bridgeMessaging";
import {
  AGENT_LITE_HISTORY_PAGE_SCALE,
  AGENT_LITE_MESSAGE_ROLE as ROLE,
  AGENT_LITE_PARAM_FIELD,
  AGENT_LITE_SEGMENT_META as META,
} from "./constants";
import { invalidAgentParam } from "./errors";

type MessageRole = (typeof ROLE)[keyof typeof ROLE];

export interface AgentLiteThreadMessage {
  id: string;
  role: MessageRole;
  text: string;
  created_at: number;
}

export interface AgentLiteThreadMessages {
  messages: AgentLiteThreadMessage[];
  has_more: boolean;
}

/** 这一段给不给插件看；给的话是哪种角色。 */
function messageRole(segment: ChatSegment): MessageRole | null {
  if (!segment.content || segment.metadata?.[META.HIDDEN] === true) return null;
  if (segment.role === "user" && segment.segType === "user") {
    const origin: unknown = segment.metadata?.[META.SYSTEM_ORIGIN];
    return typeof origin === "string" && origin ? null : ROLE.USER;
  }
  if (segment.role === "assistant" && segment.segType === "assistant_final") {
    return ROLE.ASSISTANT;
  }
  return null;
}

function toMessages(segments: readonly ChatSegment[]): AgentLiteThreadMessage[] {
  const sorted = [...segments].sort((left, right) => left.seqNo - right.seqNo);
  return sorted.flatMap((segment) => {
    const role = messageRole(segment);
    return role
      ? [{ id: segment.id, role, text: segment.content, created_at: segment.createdAt }]
      : [];
  });
}

function lastPage(pool: AgentLiteThreadMessage[], limit: number): AgentLiteThreadMessages {
  return { messages: pool.slice(-limit), has_more: pool.length > limit };
}

function fromMemory(
  segments: readonly ChatSegment[],
  limit: number,
  before: string | undefined,
): AgentLiteThreadMessages {
  const all = toMessages(segments);
  if (before === undefined) return lastPage(all, limit);
  const index = all.findIndex((message) => message.id === before);
  if (index < 0) throw invalidAgentParam(AGENT_LITE_PARAM_FIELD.BEFORE);
  return lastPage(all.slice(0, index), limit);
}

/**
 * 从库里按 seqNo 倒着翻页，攒够 `limit + 1` 条（多的一条用来判断 `has_more`）或翻到头为止。
 * 给了 `before` 时，从翻到它的那一页起才开始攒。游标必须严格变小，否则停下，不会空转。
 */
async function fromStore(
  threadId: string,
  limit: number,
  before: string | undefined,
): Promise<AgentLiteThreadMessages> {
  let pool: AgentLiteThreadMessage[] = [];
  let boundaryFound = before === undefined;
  let cursor: number | undefined;
  while (pool.length <= limit) {
    const page = await loadPage(threadId, cursor, AGENT_LITE_HISTORY_PAGE_SCALE);
    let messages = toMessages(page.segments);
    if (!boundaryFound) {
      const index = messages.findIndex((message) => message.id === before);
      boundaryFound = index >= 0;
      messages = boundaryFound ? messages.slice(0, index) : [];
    }
    pool = [...messages, ...pool];
    const next = page.minSeqNo;
    if (!page.hasMore || next === null || (cursor !== undefined && next >= cursor)) break;
    cursor = next;
  }
  if (!boundaryFound) throw invalidAgentParam(AGENT_LITE_PARAM_FIELD.BEFORE);
  return lastPage(pool, limit);
}

export async function getAgentLiteThreadMessages(
  pluginId: string,
  threadId: string,
  limit: number,
  before: string | undefined,
): Promise<AgentLiteThreadMessages> {
  if (!isThreadOwnedBy(threadId, pluginId)) {
    throw bridgeError(
      PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED,
      "thread was not created by this plugin",
    );
  }
  const chat = useChatStore.getState();
  if (!chat.threads.some((thread) => thread.id === threadId)) {
    throw new PluginAgentLiteError(PLUGIN_AGENT_LITE_ERROR_KIND.THREAD_NOT_FOUND);
  }
  const inMemory = chat.segmentsByThread[threadId];
  if (inMemory && isThreadHydrated(threadId)) {
    return fromMemory(inMemory, limit, before);
  }
  return fromStore(threadId, limit, before);
}
