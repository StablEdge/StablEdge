/**
 * P7-2 抽出：tool_delta / tool_start / tool_result / tool_permission_request
 * 四个事件的处理函数与共享的 tool call upsert 逻辑。
 */
import type { ChatSegment } from "../../entities/chat/types";
import {
  CALL_DEFERRED_TOOL_NAME,
  deferredCallInput,
  resolveToolIdentity,
} from "../../entities/chat/deferredTool";
import type { ChatState } from "../chatState";
import { sortSegments, getNextSeqNo } from "../renderTurns";
import {
  extractMutationPath,
  isEditChangesRefreshTool,
  isWorkspaceMutationTool,
  scheduleFileMutationRefresh,
} from "./fileRefresh";
import { useEditChangesStore } from "../editChangesStore";
import { notifyPendingApproval } from "./streamNotifications";
import { relayFocusApproval } from "../../features/focus/focusRemotePush";
import {
  isTerminalBackgroundStart,
  notifyTerminalBackgroundStart,
} from "../../features/background-subagents/terminalBackground";
import {
  appendAssistantSegment,
  type StreamContext,
  type StreamLocalState,
} from "./streamSegments";
import { bufferToolDeltaWrite, flushToolDelta } from "./streamToolDeltaBuffer";
import { permissionMetadata, segmentMetadata, withResultFlags } from "./toolSegmentMetadata";
import { withToolResultModelText } from "./streamDefinition";
import { scheduleStreamingSave } from "../chatPersistence";
import { asId, asText, isRecord } from "../../shared/text/payloadText";

export function resolveStreamToolCallId(
  evt: Record<string, unknown>,
  local: StreamLocalState,
  assistantTurnId: string,
): string {
  const rawId =
    (typeof evt.call_id === "string" && evt.call_id) ||
    (typeof evt.id === "string" && evt.id) ||
    "";
  if (rawId) {
    local.lastActiveToolCallId = rawId;
    return rawId;
  }
  if (local.lastActiveToolCallId) return local.lastActiveToolCallId;
  local.toolCallCounter += 1;
  return `call-${assistantTurnId}-${local.toolCallCounter}`;
}

/** 只更新本地累计状态（不写 store）：`tool_delta` 逐帧调用，写 store 由合帧决定时机。 */
function recordToolCallState(
  ctx: StreamContext,
  local: StreamLocalState,
  callId: string,
  toolName: string,
  args: string,
) {
  const state = local.toolDeltaStates.get(callId);
  if (state) {
    local.toolDeltaStates.set(callId, {
      ...state,
      toolName: toolName || state.toolName,
      args,
    });
    return;
  }
  local.toolDeltaStates.set(callId, {
    segmentId: `seg-${ctx.threadId}-delta-${callId}`,
    toolCallId: callId,
    toolName,
    args,
  });
}

/** 把 `local.toolDeltaStates[callId]` 的当前值写成 / 更新成 tool_call 段。 */
export function writeToolCallSegment(
  ctx: StreamContext,
  local: StreamLocalState,
  callId: string,
  metadata?: Record<string, unknown>,
) {
  const state = local.toolDeltaStates.get(callId);
  if (!state) return;
  const { threadId: tid, assistantTurnId } = ctx;
  const modelIterationId =
    typeof local.currentModelIterationId === "string" && local.currentModelIterationId
      ? local.currentModelIterationId
      : undefined;
  ctx.set((s: ChatState) => {
    const current = s.segmentsByThread[tid] || [];
    const existingSegment = current.find((seg) => seg.id === state.segmentId);
    if (existingSegment) {
      return {
        segmentsByThread: {
          ...s.segmentsByThread,
          [tid]: current.map((seg) =>
            seg.id === state.segmentId
              ? {
                  ...seg,
                  content: state.args,
                  toolCallId: state.toolCallId,
                  toolName: state.toolName || seg.toolName,
                  metadata: metadata ?? seg.metadata,
                }
              : seg,
          ),
        },
      };
    }
    const seg: ChatSegment = {
      id: state.segmentId,
      threadId: tid,
      turnId: assistantTurnId,
      seqNo: getNextSeqNo(current),
      createdAt: Date.now(),
      role: "assistant",
      segType: "tool_call",
      content: state.args,
      toolCallId: state.toolCallId,
      toolName: state.toolName,
      modelIterationId,
      metadata,
    };
    return {
      segmentsByThread: {
        ...s.segmentsByThread,
        [tid]: sortSegments([...current, seg]),
      },
    };
  });
}

/** 立即写入（`tool_start` 等一次性事件用）。先冲刷该 thread 的合帧缓冲，保证顺序。 */
export function upsertToolCallSegment(
  ctx: StreamContext,
  local: StreamLocalState,
  callId: string,
  toolName: string,
  args: string,
  metadata?: Record<string, unknown>,
) {
  flushToolDelta(ctx.threadId);
  recordToolCallState(ctx, local, callId, toolName, args);
  writeToolCallSegment(ctx, local, callId, metadata);
}

function saveAfterToolDeltaFlush(ctx: StreamContext) {
  scheduleStreamingSave(ctx.threadId, ctx.get().segmentsByThread[ctx.threadId] || []);
}

export interface HandleToolDeltaOptions {
  /**
   * 逐帧直写 store，不合帧。只给"其它事件也逐帧直写"的消费方（任务 builder 流）用，
   * 否则合帧的工具段会排到后来的文本段之后。聊天主流走默认的合帧。
   */
  immediate?: boolean;
}

export function handleToolDelta(
  evt: Record<string, unknown>,
  ctx: StreamContext,
  local: StreamLocalState,
  options?: HandleToolDeltaOptions,
) {
  if (typeof evt.model_iteration_id === "string" && evt.model_iteration_id) {
    local.currentModelIterationId = evt.model_iteration_id;
  }
  const callId = resolveStreamToolCallId(evt, local, ctx.assistantTurnId);
  const currentState = local.toolDeltaStates.get(callId);
  const nextName = (typeof evt.name === "string" && evt.name) || currentState?.toolName || "";
  const deltaArgs = typeof evt.args === "string" ? evt.args : "";
  const nextArgs = `${currentState?.args ?? ""}${deltaArgs}`;
  if (!nextName && !nextArgs) return;
  if (options?.immediate) {
    upsertToolCallSegment(ctx, local, callId, nextName, nextArgs, segmentMetadata(evt));
    return;
  }
  recordToolCallState(ctx, local, callId, nextName, nextArgs);
  bufferToolDeltaWrite(
    ctx,
    local,
    callId,
    () => writeToolCallSegment(ctx, local, callId, segmentMetadata(evt)),
    saveAfterToolDeltaFlush,
  );
}

export function handleToolStart(
  evt: Record<string, unknown>,
  ctx: StreamContext,
  local: StreamLocalState,
) {
  if (typeof evt.model_iteration_id === "string" && evt.model_iteration_id) {
    local.currentModelIterationId = evt.model_iteration_id;
  }
  flushToolDelta(ctx.threadId);
  const resolvedCallId = resolveStreamToolCallId(evt, local, ctx.assistantTurnId);
  const existingState = local.toolDeltaStates.get(resolvedCallId);
  const eventTool = typeof evt.tool === "string" ? evt.tool : "";
  const eventInput = typeof evt.input === "string" ? evt.input : "";
  const streamedName = existingState?.toolName || "";
  // 延迟调用的 tool_start 报的是真实工具；段落保留模型发出的外层调用，历史才对得上。
  const deferred = evt.deferred === true || streamedName === CALL_DEFERRED_TOOL_NAME;
  const resolvedName = deferred ? CALL_DEFERRED_TOOL_NAME : eventTool || streamedName;
  const finalArgs =
    existingState?.args || (deferred ? deferredCallInput(eventTool, eventInput) : eventInput);

  const metadata = segmentMetadata(evt);
  if (resolvedName || finalArgs) {
    upsertToolCallSegment(ctx, local, resolvedCallId, resolvedName, finalArgs, metadata);
  }
  const identity = resolveToolIdentity(resolvedName, finalArgs);
  local.pendingToolCalls.set(resolvedCallId, {
    toolCallId: resolvedCallId,
    toolName: identity.toolName,
    args: identity.input,
  });
}

export function handleToolResult(
  evt: Record<string, unknown>,
  ctx: StreamContext,
  local: StreamLocalState,
) {
  // 入参段必须落在结果段前面：先写掉合帧缓冲里的最后一段入参。
  flushToolDelta(ctx.threadId);
  const resolvedCallId = (typeof evt.call_id === "string" && evt.call_id) || "";
  const matchedById = resolvedCallId ? local.pendingToolCalls.get(resolvedCallId) : undefined;
  const eventToolName = asId(evt.tool);
  // 结果帧字段类型不可信（前端空值审查 B2）：output 可能是结构化对象。
  const outputText = asText(evt.output);
  const matched =
    matchedById ??
    [...local.pendingToolCalls.values()].find((entry) => entry.toolName === eventToolName);
  if (matched?.toolCallId) {
    local.pendingToolCalls.delete(matched.toolCallId);
  }
  const toolName = eventToolName || matched?.toolName || "";
  const toolCallId = matched?.toolCallId || resolvedCallId;
  const modelIterationId =
    (typeof evt.model_iteration_id === "string" && evt.model_iteration_id) ||
    local.currentModelIterationId ||
    undefined;
  const eventId = typeof evt.event_id === "string" ? evt.event_id : undefined;
  const segmentId = toolCallId
    ? `seg-${ctx.assistantTurnId}-tool-result-${toolCallId}`
    : `seg-${ctx.assistantTurnId}-tool-result-${eventId || toolName || "unknown"}`;
  ctx.set((s: ChatState) => {
    const current = s.segmentsByThread[ctx.threadId] || [];
    const existing = current.find((segment) => segment.id === segmentId);
    const patch: ChatSegment = existing
      ? {
          ...existing,
          content: outputText,
          toolCallId,
          toolName,
          eventId: eventId || existing.eventId,
          modelIterationId: modelIterationId || existing.modelIterationId,
          metadata: withResultFlags(withToolResultModelText(existing.metadata, evt), evt),
        }
      : {
          id: segmentId,
          threadId: ctx.threadId,
          turnId: ctx.assistantTurnId,
          seqNo: getNextSeqNo(current),
          createdAt: Date.now(),
          role: "assistant",
          segType: "tool_result",
          content: outputText,
          toolCallId,
          toolName,
          eventId,
          modelIterationId,
          metadata: withResultFlags(withToolResultModelText(segmentMetadata(evt), evt), evt),
        };
    return {
      segmentsByThread: {
        ...s.segmentsByThread,
        [ctx.threadId]: sortSegments(
          existing
            ? current.map((segment) => (segment.id === segmentId ? patch : segment))
            : [...current, patch],
        ),
      },
    };
  });
  if (resolvedCallId) {
    local.toolDeltaStates.delete(resolvedCallId);
  }
  if (isTerminalBackgroundStart(toolName, evt.output)) notifyTerminalBackgroundStart(ctx.threadId);
  // 任何会改变磁盘内容的工具完成后，节流刷新文件树 + 编辑器 + git 状态，使工作区
  // 在 agent 写盘期间接近实时跟进：file_* 按入参路径做定向失效；terminal 的
  // execute / wait / kill 无法得知改了哪些文件，`extractMutationPath` 返回 null 即整树刷新。
  //
  // 只刷新、不打开：写盘保持静默（文件树出现改动徽标即可），用户点开文件时才在
  // 行号槽看到红绿条与逐块 Keep/Undo，不替他抢占编辑器。
  if (isWorkspaceMutationTool(toolName, matched?.args)) {
    scheduleFileMutationRefresh(extractMutationPath(toolName, matched?.args));
  }
  // 改动栏不跟终端结果刷：宿主每次都要整读全部改动，一轮结束 / 切到对话时照常刷新。
  if (isEditChangesRefreshTool(toolName, matched?.args)) {
    useEditChangesStore.getState().scheduleRefresh(ctx.threadId);
  }
}

export function handleToolPermissionRequest(evt: Record<string, unknown>, ctx: StreamContext) {
  const approvalId = asId(evt.approval_id);
  const toolName = asId(evt.tool_name);
  const toolInput = isRecord(evt.tool_input) ? evt.tool_input : {};
  appendAssistantSegment(ctx, "tool_permission", "", {
    metadata: permissionMetadata(evt, approvalId, toolName, toolInput),
  });
  if (evt.group_leader !== false) notifyPendingApproval(ctx.threadId, approvalId, toolName);
  relayFocusApproval(ctx.threadId, evt, approvalId, toolName, toolInput);
}
