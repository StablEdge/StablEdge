/**
 * `user_message_definition`：sidecar 回传本轮用户消息实际发给模型的全文与
 * definitionState，写进该用户段的 metadata，下一轮组装历史时原样回放
 * （`historyAssembly`）。界面显示仍只用段的 `content`。工具结果上的
 * `<definition-reminder>` 同理（`handleToolResultReminder`）。
 */
import {
  readToolImageInjection,
  TOOL_IMAGE_INJECTION_FIELD,
  TOOL_IMAGE_INJECTION_METADATA_KEY,
} from "../../entities/chat/toolImageInjection";
import type { ChatSegment } from "../../entities/chat/types";
import { SSE_AGENT_EVENT } from "../../platform/events";
import type { ChatState } from "../chatState";
import type { StreamContext } from "./streamSegments";
import { userSteerIdOf } from "../../entities/chat/userSteer";

/** 本轮的用户段：排在助手轮所有段之前的最后一条用户段（运行中插话段自带全文，不算）。 */
export function findTurnUserSegment(
  segs: ChatSegment[],
  assistantTurnId: string,
): ChatSegment | undefined {
  const assistantSeqs = segs
    .filter((segment) => segment.turnId === assistantTurnId)
    .map((segment) => segment.seqNo);
  if (assistantSeqs.length === 0) return undefined;
  const firstAssistantSeq = Math.min(...assistantSeqs);
  let found: ChatSegment | undefined;
  for (const segment of segs) {
    if (segment.segType !== "user" || segment.seqNo >= firstAssistantSeq) continue;
    if (userSteerIdOf(segment)) continue;
    if (!found || segment.seqNo > found.seqNo) found = segment;
  }
  return found;
}

function readDefinitionState(raw: unknown): Record<string, unknown> | undefined {
  return raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : undefined;
}

/**
 * 用户段（轮初用户段、轮中送达等系统轮用户段）的模型全文：与展示原文不同时才写进 metadata，
 * 下一轮 `historyAssembly` 原样回放；相同或为空时不另存，界面始终只显示 `content`。
 */
export function withUserModelText(
  metadata: Record<string, unknown>,
  modelText: string,
  content: string,
): Record<string, unknown> {
  return modelText && modelText !== content ? { ...metadata, modelContent: modelText } : metadata;
}

export function handleUserMessageDefinition(evt: Record<string, unknown>, ctx: StreamContext) {
  const modelContent = typeof evt.model_content === "string" ? evt.model_content : "";
  const definitionState = readDefinitionState(evt.definition_state);
  const { threadId: tid } = ctx;
  const assistantTurnId = ctx.rootAssistantTurnId ?? ctx.assistantTurnId;
  ctx.set((s: ChatState) => {
    const segs = s.segmentsByThread[tid] || [];
    const target = findTurnUserSegment(segs, assistantTurnId);
    if (!target) return {};
    const {
      modelContent: _previous,
      definitionState: _previousState,
      ...rest
    } = target.metadata || {};
    const metadata: Record<string, unknown> = {
      ...withUserModelText(rest, modelContent, target.content),
      ...(definitionState ? { definitionState } : {}),
    };
    return {
      segmentsByThread: {
        ...s.segmentsByThread,
        [tid]: segs.map((segment) =>
          segment.id === target.id ? { ...segment, metadata } : segment,
        ),
      },
    };
  });
}

function readCallIds(raw: unknown): Set<string> {
  if (!Array.isArray(raw)) return new Set();
  return new Set(raw.filter((id): id is string => typeof id === "string" && id.length > 0));
}

/**
 * `skill_result_withheld`：DAB 拒收了某些技能结果，sidecar 已把它们换成占位文本重发（Q279）。
 * 被拒的结果可能出自更早的回合，所以按 toolCallId 在整个线程里找；同一个 id 有多段结果时只改最后一段
 * （与 sidecar 按最近配对判断一致）。只改 `modelContent`，卡片仍显示原输出，下一轮回放带的是占位文本。
 */
export function handleSkillResultWithheld(evt: Record<string, unknown>, ctx: StreamContext) {
  const callIds = readCallIds(evt.call_ids);
  const modelContent = typeof evt.model_content === "string" ? evt.model_content : "";
  if (callIds.size === 0 || !modelContent) return;
  const { threadId: tid } = ctx;
  ctx.set((s: ChatState) => {
    const segs = s.segmentsByThread[tid] || [];
    const lastIndexById = new Map<string, number>();
    segs.forEach((segment, index) => {
      const id = segment.toolCallId;
      if (segment.segType === "tool_result" && typeof id === "string" && callIds.has(id)) {
        lastIndexById.set(id, index);
      }
    });
    if (lastIndexById.size === 0) return {};
    const targets = new Set(lastIndexById.values());
    return {
      segmentsByThread: {
        ...s.segmentsByThread,
        [tid]: segs.map((segment, index) =>
          targets.has(index)
            ? { ...segment, metadata: { ...(segment.metadata || {}), modelContent } }
            : segment,
        ),
      },
    };
  });
}

/**
 * `tool_result` 帧上的 `model_content`：单条超限、模型看到的是截断版时随结果帧直接带上，
 * 随后的 `tool_result_reminder` 帧丢了也能按模型看到的正文回放；预算再裁剪时 reminder 帧覆盖它。
 */
export function withToolResultModelText(
  metadata: Record<string, unknown> | undefined,
  evt: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const modelContent = typeof evt.model_content === "string" ? evt.model_content : "";
  return modelContent ? { ...(metadata || {}), modelContent } : metadata;
}

/**
 * `tool_result_reminder`：sidecar 在某条工具结果末尾追加了 `<definition-reminder>`，
 * 或该结果被截断 / 预算裁剪过（`model_content` 是模型实际看到的正文），
 * 或它是产图调用（`image_injection` 是当时的附图决定，见 `toolImageInjection`）。
 * 两者只进该工具结果段的 metadata，`content` 不变（卡片仍显示完整输出），
 * 下一轮组装历史时随工具条目回传，sidecar 优先用 `modelContent` 回放、再拼回 reminder。
 */
export function handleToolResultReminder(evt: Record<string, unknown>, ctx: StreamContext) {
  const callId = typeof evt.call_id === "string" ? evt.call_id : "";
  const reminder = typeof evt.reminder === "string" ? evt.reminder : "";
  const modelContent = typeof evt.model_content === "string" ? evt.model_content : "";
  const imageInjection = readToolImageInjection(evt[TOOL_IMAGE_INJECTION_FIELD]);
  if (!callId || (!reminder && !modelContent && !imageInjection)) return;
  const definitionState = reminder ? readDefinitionState(evt.definition_state) : undefined;
  const { threadId: tid, assistantTurnId } = ctx;
  ctx.set((s: ChatState) => {
    const segs = s.segmentsByThread[tid] || [];
    const target = segs.find(
      (segment) =>
        segment.segType === "tool_result" &&
        segment.turnId === assistantTurnId &&
        segment.toolCallId === callId,
    );
    if (!target) return {};
    const metadata: Record<string, unknown> = {
      ...(target.metadata || {}),
      ...(reminder ? { definitionReminder: reminder } : {}),
      ...(definitionState ? { definitionState } : {}),
      ...(modelContent ? { modelContent } : {}),
      ...(imageInjection ? { [TOOL_IMAGE_INJECTION_METADATA_KEY]: imageInjection } : {}),
    };
    return {
      segmentsByThread: {
        ...s.segmentsByThread,
        [tid]: segs.map((segment) =>
          segment.id === target.id ? { ...segment, metadata } : segment,
        ),
      },
    };
  });
}

/** 本模块三个帧的分发子表，由 `STREAM_EVENT_HANDLERS` 展开。 */
export const DEFINITION_EVENT_HANDLERS: Record<
  string,
  (evt: Record<string, unknown>, ctx: StreamContext) => void
> = {
  [SSE_AGENT_EVENT.USER_MESSAGE_DEFINITION]: handleUserMessageDefinition,
  [SSE_AGENT_EVENT.TOOL_RESULT_REMINDER]: handleToolResultReminder,
  [SSE_AGENT_EVENT.SKILL_RESULT_WITHHELD]: handleSkillResultWithheld,
};
