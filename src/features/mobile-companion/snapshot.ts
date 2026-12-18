/**
 * 手机随行：从桌面 chatStore 算出手机要看的东西（docs/手机随行配对方案.md §6.2）。
 *
 * 全是纯函数——输入是 store 里的线程与 segment，输出是发给手机的 JSON。字段名用 snake_case，
 * 与帧协议一致；手机端 `Conversation` / `Need` 按这里的字段解码。
 */
import type { ChatSegment, Thread } from "../../entities/chat/types";
import { MOBILE_HIDDEN_INPUT_KINDS } from "../../entities/chat/secretInputKinds";
import { isPendingApprovalOverdue } from "../chat/decision-card/approvalOverdue";
import type { MobileActivity } from "./bridgeActivity";
import { approvalDetail, type MobileApprovalDetail } from "./bridgeApproval";
import type { MobilePhase } from "./bridgePhase";
import { splitMessage, type MobileAttachment, type MobileQuote } from "./messageAttachments";
import { fitProcess, processTurns } from "./processItems";
import { isSystemNotice, noticeOf, type MobileNotice } from "./bridgeNotices";
import { questionHistoryOf, type MobileQuestionHistory } from "./bridgeQuestionHistory";
import { phoneStatusText } from "./bridgeStatusText";
import { cardSegments } from "./cardSegments";

/** 快照里最多带多少条对话（按最近更新）。 */
export const SNAPSHOT_CONVERSATION_LIMIT = 50;
/** `conversation.messages` 最多回多少条。 */
export const MESSAGE_LIMIT = 40;
/** 单条文本的上限，避免一条长回复把帧撑爆（宿主入站上限 64 KiB，出站也别太大）。 */
export const TEXT_LIMIT = 4000;
const PREVIEW_LIMIT = 160;
const QUESTION_TEXT_LIMIT = 500;

/**
 * 单帧字节预算（UTF-8 JSON）。宿主对出站帧兑底 64 KiB，超了直接不发；这里先裁到预算内，
 * 给帧信封与同帧的对话摘要留余量。中文一个字 3 字节，按字符数估会少算三倍。
 */
export const MESSAGES_BYTE_BUDGET = 40 * 1024;
/** 过程条目（思考 / 工具）另算，不挤正文。 */
export const PROCESS_BYTE_BUDGET = 14 * 1024;
export const CONVERSATIONS_BYTE_BUDGET = 40 * 1024;
export const NEEDS_BYTE_BUDGET = 16 * 1024;

const encoder = new TextEncoder();
export const jsonBytes = (value: unknown): number => encoder.encode(JSON.stringify(value)).length;

/** 从最新（末尾）往前收，放不下就停；顺序不变。 */
export function fitNewest<T>(items: readonly T[], budget: number): T[] {
  let used = 0;
  let start = items.length;
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const size = jsonBytes(items[i]) + 1;
    if (used + size > budget) break;
    used += size;
    start = i;
  }
  return items.slice(start);
}

/** 按顺序收，放不下的跳过；`must` 为真的一律保留（运行中 / 等待中的对话）。 */
export function fitInOrder<T>(
  items: readonly T[],
  budget: number,
  must: (item: T) => boolean = () => false,
): T[] {
  let used = items.filter(must).reduce((sum, item) => sum + jsonBytes(item) + 1, 0);
  return items.filter((item) => {
    if (must(item)) return true;
    const size = jsonBytes(item) + 1;
    if (used + size > budget) return false;
    used += size;
    return true;
  });
}

export type MobileConversationStatus = "running" | "done" | "failed";

export type MobileConversation = {
  /** 待办 / 终端 / 子代理 / 上下文用量的摘要（bridgeActivity.ts），由桥补上。 */
  activity?: MobileActivity;
  /** 运行阶段（bridgePhase.ts）；不在运行时为 null，由桥补上。 */
  phase?: MobilePhase | null;
  id: string;
  /** 绑定的项目 uuid；全局对话为 null。 */
  project_id: string | null;
  /** 侧栏置顶（原始标记；桌面每个列表只把最近更新的 10 条当置顶显示）。 */
  is_pinned?: boolean;
  /** 所在分组；未分组、全局对话为 null。 */
  folder_id?: string | null;
  title: string;
  /** Unix 毫秒。 */
  updated_at: number;
  status: MobileConversationStatus;
  /** 正在做什么（运行中时的状态行或最近的工具）。 */
  now: string;
  /** 最近一次用户请求。 */
  ask: string | null;
  /** Agent 最新一条回复的摘要。 */
  last: string;
  /** 有未处理的审批 / 提问。 */
  waiting: boolean;
  /** 这条对话下一轮用的模型；桌面目录里没有时为 null。 */
  model_key: string | null;
  /** 思考档位的显示文字（与 `models.list` 的 efforts 一致）；模型没有档位时为 null。 */
  effort: string | null;
  /** 桌面档位切换器的取值：agent / complex / chat / plan / task / focus。 */
  mode: string;
};

/** 对话的模型 / 档位 / 模式，由调用方从 modelStore 与 chatStore 解析好传进来。 */
export type ConversationSetting = Pick<MobileConversation, "model_key" | "effort" | "mode">;

const DEFAULT_SETTING: ConversationSetting = { model_key: null, effort: null, mode: "agent" };

export type MobileQuestion = {
  id: string;
  question: string;
  options: string[];
  allow_multiple: boolean;
};

/**
 * 「待确定」表（question_ask）的提问：伪装成单题提问卡发给手机，这里是额外信息。
 * `no` 是主对话里的编号（#3），`source_title` 是发问的对话标题（≤ 80）。
 */
export type MobileDecision = { no: number; source_title?: string };

export type MobileNeed = {
  /**
   * `a:<approvalId>` / `q:<questionId>` / `d:<thread_question id>`：前缀定类型，手机原样带回即可。
   * `d:` 的 `kind` 仍是 `"question"`（旧版手机只认这两种）。
   */
  id: string;
  conversation_id: string;
  conversation_title: string;
  created_at: number;
  title: string;
  kind: "approval" | "question";
  /** 审批：要执行的命令预览（可能为空）。 */
  command?: string;
  /** 审批：风险说明或工具名。 */
  reason?: string;
  tool_name?: string;
  /** 提问：问题列表；第一题的选项同时放在 `options`，方便只认单题的手机端。 */
  questions?: MobileQuestion[];
  options?: string[];
  /** 密钥 / 账号密码类提问不能在手机上回答，只能回桌面处理。 */
  answerable: boolean;
  /** 审批才有：按类别压缩的卡片详情（bridgeApproval.ts）。 */
  approval?: MobileApprovalDetail;
  /** 待确定项（`d:`）才有。 */
  decision?: MobileDecision;
};

/**
 * `truncated`：正文超长被裁了，手机提示「完整内容在电脑上查看」。
 * `thinking`：仅 Agent 回复有，这条回复前的思考全文字符数；没有明文思考时为 null。全文用 `message.thinking` 拉。
 */
export type MobileMessage = {
  id: string;
  is_user: boolean;
  text: string;
  /** 过程条目（processItems.ts）、系统提示与提问历史（§6.21）才有；正文条目不带。 */
  kind?: "thinking" | "tool" | "notice" | "question";
  notice?: MobileNotice;
  question?: MobileQuestionHistory;
  chars?: number;
  name?: string;
  title?: string;
  explore?: boolean;
  status?: "running" | "ok" | "failed";
  deliverable?: true;
  count?: number;
  truncated?: true;
  thinking?: { chars: number } | null;
  /** 仅用户消息、有附件时才有（messageAttachments.ts）。 */
  attachments?: MobileAttachment[];
  /** 仅用户消息、引用了别的对话时才有。 */
  quotes?: MobileQuote[];
};

/** 侧栏分组（宿主镜像，按宿主显示顺序）；`icon` / `color` 是桌面的 key，手机自己映射。 */
export type MobileFolder = {
  id: string;
  name: string;
  icon: string;
  color: string;
  pinned: boolean;
};

export type MobileProject = {
  id: string;
  name: string;
  count: number;
  /** local / ssh / composite（联调组）。 */
  kind: string;
  pinned: boolean;
  folders: MobileFolder[];
};

const NEED_APPROVAL = "a:";
export const NEED_QUESTION = "q:";
export const NEED_DECISION = "d:";

export type NeedKind = "approval" | "question" | "decision";
const COMMAND_PREVIEW_CHARS = 240;

export function parseNeedId(needId: string): { kind: NeedKind; rawId: string } | null {
  if (needId.startsWith(NEED_APPROVAL) && needId.length > NEED_APPROVAL.length) {
    return { kind: "approval", rawId: needId.slice(NEED_APPROVAL.length) };
  }
  if (needId.startsWith(NEED_QUESTION) && needId.length > NEED_QUESTION.length) {
    return { kind: "question", rawId: needId.slice(NEED_QUESTION.length) };
  }
  if (needId.startsWith(NEED_DECISION) && needId.length > NEED_DECISION.length) {
    return { kind: "decision", rawId: needId.slice(NEED_DECISION.length) };
  }
  return null;
}

const str = (value: unknown): string => (typeof value === "string" ? value : "");

export function clip(text: string, limit: number): string {
  const trimmed = text.trim();
  return trimmed.length > limit ? `${trimmed.slice(0, limit)}…` : trimmed;
}

function oneLine(text: string, limit: number): string {
  return clip(text.replace(/\s+/g, " "), limit);
}

/** 用户自己发的消息（系统生成的唤醒轮、跨对话来信不算）。 */
export function isUserMessage(segment: ChatSegment): boolean {
  return (
    segment.segType === "user" && !segment.metadata?.systemOrigin && !segment.metadata?.peerMessages
  );
}

export function isAssistantText(segment: ChatSegment): boolean {
  return segment.segType === "assistant_final" && segment.content.trim().length > 0;
}

function commandPreview(toolInput: unknown): string {
  if (!toolInput || typeof toolInput !== "object") return "";
  const input = toolInput as Record<string, unknown>;
  const text = str(input.command) || str(input.input) || str(input.path) || str(input.url);
  return oneLine(text, COMMAND_PREVIEW_CHARS);
}

function questionsOf(metadata: Record<string, unknown>): {
  questions: MobileQuestion[];
  secret: boolean;
} {
  const raw = Array.isArray(metadata.questions) ? metadata.questions : [];
  let secret = false;
  const questions: MobileQuestion[] = [];
  raw.forEach((item: unknown, index) => {
    if (!item || typeof item !== "object") return;
    const spec = item as Record<string, unknown>;
    if (MOBILE_HIDDEN_INPUT_KINDS.has(str(spec.inputKind))) secret = true;
    questions.push({
      id: str(spec.id) || `q${index + 1}`,
      question: clip(str(spec.question), QUESTION_TEXT_LIMIT),
      options: (Array.isArray(spec.options) ? spec.options : [])
        .map((option: unknown) =>
          // 选项不裁：手机回传的是选项原文，要与桌面提问卡逐字对上。
          option && typeof option === "object" ? str((option as { label?: unknown }).label) : "",
        )
        .filter((label) => label.length > 0),
      allow_multiple: spec.allowMultiple === true,
    });
  });
  if (questions.length === 0 && str(metadata.question)) {
    questions.push({
      id: "q1",
      question: clip(str(metadata.question), QUESTION_TEXT_LIMIT),
      options: [],
      allow_multiple: false,
    });
  }
  return { questions, secret };
}

/** 一个 segment 若是仍在等待的审批 / 提问，转成手机的待处理项。 */
export function needOf(
  segment: ChatSegment,
  thread: Pick<Thread, "id" | "title">,
): MobileNeed | null {
  const metadata = segment.metadata ?? {};
  const base = {
    conversation_id: thread.id,
    conversation_title: thread.title,
    created_at: segment.createdAt,
  };
  if (segment.segType === "tool_permission") {
    const approvalId = str(metadata.approvalId);
    if (!approvalId || (str(metadata.status) || "pending") !== "pending") return null;
    const toolName = str(metadata.toolName);
    const command = commandPreview(metadata.toolInput);
    const subagent = str(metadata.subagentLabel);
    return {
      ...base,
      id: `${NEED_APPROVAL}${approvalId}`,
      kind: "approval",
      title: command || toolName,
      command,
      reason: subagent ? `${subagent} · ${toolName}` : toolName,
      tool_name: toolName,
      answerable: true,
      approval: approvalDetail(metadata),
    };
  }
  if (segment.segType === "ask_question") {
    const questionId = str(metadata.questionId);
    if (!questionId || metadata.answer || metadata.answerExpired) return null;
    const { questions, secret } = questionsOf(metadata);
    return {
      ...base,
      id: `${NEED_QUESTION}${questionId}`,
      kind: "question",
      title: questions[0]?.question ?? "",
      questions,
      options: questions[0]?.options ?? [],
      answerable: !secret,
    };
  }
  return null;
}

export function needsOf(
  thread: Pick<Thread, "id" | "title">,
  segments: readonly ChatSegment[] | undefined,
): MobileNeed[] {
  const needs: MobileNeed[] = [];
  for (const segment of cardSegments(segments)) {
    const need = needOf(segment, thread);
    if (need) needs.push(need);
  }
  return needs;
}

export type ConversationInputs = {
  thread: Thread;
  segments: readonly ChatSegment[] | undefined;
  streaming: boolean;
  statusText: string | null | undefined;
  failed: boolean;
  setting?: ConversationSetting;
};

export function summarizeConversation(input: ConversationInputs): MobileConversation {
  const { thread, segments = [], streaming, statusText, failed, setting = DEFAULT_SETTING } = input;
  let ask: string | null = null;
  let last = "";
  let now = "";
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const segment = segments[i];
    if (!last && isAssistantText(segment)) last = oneLine(segment.content, PREVIEW_LIMIT);
    if (ask === null && isUserMessage(segment) && !isSystemNotice(segment)) {
      ask = oneLine(segment.content, PREVIEW_LIMIT);
    }
    if (!now && streaming && segment.segType === "tool_call") {
      now = str(segment.toolName) || str(segment.metadata?.toolName);
    }
    if (last && ask !== null && (now || !streaming)) break;
  }
  if (streaming && statusText) now = oneLine(phoneStatusText(statusText), PREVIEW_LIMIT) || now;
  return {
    id: thread.id,
    project_id: thread.workspaceUuid ?? null,
    title: thread.title,
    updated_at: thread.updatedAt,
    status: streaming ? "running" : failed ? "failed" : "done",
    now,
    ask,
    last,
    waiting: cardSegments(segments).some((s) => needOf(s, thread) && !isPendingApprovalOverdue(s)),
    model_key: setting.model_key,
    effort: setting.effort,
    mode: setting.mode,
  };
}

/**
 * 手机聊天页的消息：用户发的、Agent 的回复、系统提示与提问历史，最近 `MESSAGE_LIMIT` 条、不超过字节预算。
 * `more`：更早的消息没带上（只在电脑上看得到）。
 */
export function messageWindow(segments: readonly ChatSegment[] | undefined): {
  messages: MobileMessage[];
  more: boolean;
} {
  if (!segments) return { messages: [], more: false };
  const thinking = thinkingByMessage(segments);
  const all: MobileMessage[] = [];
  const seqOf = new Map<string, number>();
  for (const segment of segments) {
    const extra = noticeOf(segment) ?? questionHistoryOf(segment);
    if (extra) {
      seqOf.set(extra.id, segment.seqNo);
      all.push(extra);
    } else if (isUserMessage(segment) || isAssistantText(segment)) {
      const isUser = segment.segType === "user";
      const { text, attachments, quotes } = splitMessage(segment.content, isUser);
      const thought = thinking.get(segment.id);
      seqOf.set(segment.id, segment.seqNo);
      all.push({
        id: segment.id,
        is_user: isUser,
        text: clip(text, TEXT_LIMIT),
        ...(text.length > TEXT_LIMIT ? { truncated: true as const } : {}),
        ...(isUser ? {} : { thinking: thought ? { chars: [...thought].length } : null }),
        ...(attachments.length > 0 ? { attachments } : {}),
        ...(quotes.length > 0 ? { quotes } : {}),
      });
    }
  }
  const texts = fitNewest(all.slice(-MESSAGE_LIMIT), MESSAGES_BYTE_BUDGET);
  const fromSeq = texts.length > 0 ? (seqOf.get(texts[0].id) ?? 0) : 0;
  const process = fitProcess(processTurns(segments), fromSeq, PROCESS_BYTE_BUDGET);
  // 正文与过程按时间穿插；`seq` 只用来排序，不发给手机。
  const ordered = [
    ...texts.map((item) => ({ item: item as MobileMessage, seq: seqOf.get(item.id) ?? 0 })),
    ...process.map(({ seq, ...item }) => ({ item: item as MobileMessage, seq })),
  ].sort((a, b) => a.seq - b.seq);
  return { messages: ordered.map((entry) => entry.item), more: texts.length < all.length };
}

/**
 * 每条 Agent 回复（`assistant_final` 有正文）前的思考全文：上一条消息之后到这条回复之间的所有
 * `thinking` 段。相邻的段是同一段思考的流式分片，直接拼（与桌面 renderTurns 一致）；被工具调用等隔开的
 * 多段用空行连接。`thinking_blocks`（加密 / 签名块）不算。没有正文的思考（被停掉的一轮）不挂。
 */
export function thinkingByMessage(segments: readonly ChatSegment[]): Map<string, string> {
  const out = new Map<string, string>();
  const parts: string[] = [];
  let joined = false;
  for (const segment of segments) {
    if (segment.segType === "thinking") {
      if (joined && parts.length > 0) parts[parts.length - 1] += segment.content;
      else parts.push(segment.content);
      joined = true;
      continue;
    }
    if (segment.segType === "thinking_blocks") continue;
    joined = false;
    if (segment.segType === "user") parts.length = 0;
    else if (isAssistantText(segment)) {
      const text = parts
        .map((part) => part.trim())
        .filter(Boolean)
        .join("\n\n");
      if (text) out.set(segment.id, text);
      parts.length = 0;
    }
  }
  return out;
}

export function messagesOf(segments: readonly ChatSegment[] | undefined): MobileMessage[] {
  return messageWindow(segments).messages;
}

/** 快照要带哪些对话：最近更新的若干条，外加任何有待处理项或正在运行的。 */
export function pickConversations(
  threads: readonly Thread[],
  keep: (thread: Thread) => boolean,
  limit = SNAPSHOT_CONVERSATION_LIMIT,
): Thread[] {
  const sorted = [...threads].sort((a, b) => b.updatedAt - a.updatedAt);
  return sorted.filter((thread, index) => index < limit || keep(thread));
}

export function projectsOf(
  workspaces: readonly { uuid: string; name: string; is_pinned?: boolean; kind?: string }[],
  threads: readonly Thread[],
  foldersByWorkspace: Readonly<Record<string, readonly MobileFolder[]>> = {},
): MobileProject[] {
  const counts = new Map<string, number>();
  for (const thread of threads) {
    if (thread.workspaceUuid) {
      counts.set(thread.workspaceUuid, (counts.get(thread.workspaceUuid) ?? 0) + 1);
    }
  }
  return workspaces.map((workspace) => ({
    id: workspace.uuid,
    name: workspace.name,
    count: counts.get(workspace.uuid) ?? 0,
    kind: workspace.kind || "local",
    pinned: workspace.is_pinned === true,
    folders: (foldersByWorkspace[workspace.uuid] ?? []).map(
      ({ id, name, icon, color, pinned }) => ({ id, name, icon, color, pinned }),
    ),
  }));
}
