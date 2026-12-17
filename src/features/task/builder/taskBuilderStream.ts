import { tTasks } from "../../../i18n/t";
import { CMD } from "../../../platform/commands";
import {
  EVENT,
  SSE_AGENT_EVENT,
  SSE_STREAM_ID_FIELD,
  SSE_TYPE_DONE,
  SSE_TYPE_ERROR,
} from "../../../platform/events";
import { invokeCmd } from "../../../platform/invoke";
import { listenHostEvent } from "../../../platform/listen";
import { rejectForeignThreadFrame, STREAM_GUARD_SOURCE } from "../../../platform/streamFrameGuard";
// 直接从定义处 streamSegments 取：经 streamHandlers 桶（index）会绕回任务图 store 成环。
import {
  appendAssistantSegment,
  createStreamLocalState,
  retractIterationText,
  type StreamContext,
  type StreamLocalState,
} from "../../../stores/streamHandlers/streamSegments";
import {
  handleToolDelta,
  handleToolResult,
  handleToolStart,
} from "../../../stores/streamHandlers/streamTool";
import type { TaskGraphOperationEvent } from "./graphOpApplier";
import type {
  TaskBuilderApproval,
  TaskBuilderQuestion,
  TaskBuilderShellPolicy,
  TaskGraphOperationHandler,
} from "./taskBuilderTypes";

const SHELL_POLICIES: readonly TaskBuilderShellPolicy[] = ["auto", "once", "always"];

const eventRecord = (payload: unknown): Record<string, unknown> | null =>
  payload !== null && typeof payload === "object" ? (payload as Record<string, unknown>) : null;

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

interface TaskBuilderStreamOptions {
  streamId: string;
  streamContext: () => StreamContext | null;
  streamLocal: () => StreamLocalState;
  operationHandler: () => TaskGraphOperationHandler | null;
  setError: (error: string) => void;
  setQuestion: (question: TaskBuilderQuestion) => void;
  setApproval: (approval: TaskBuilderApproval) => void;
  requestAttention: () => void;
  settle: (error: string | null) => void;
}

async function applyGraphOperation(
  payload: Record<string, unknown>,
  options: TaskBuilderStreamOptions,
): Promise<void> {
  const operationId = typeof payload.operation_id === "string" ? payload.operation_id : "";
  const operation = typeof payload.operation === "string" ? payload.operation : "";
  try {
    if (!operationId || !operation) {
      throw new Error(tTasks("builder.errorFailed"));
    }
    const handler = options.operationHandler();
    if (!handler) throw new Error(tTasks("builder.errorNoCanvas"));
    const event: TaskGraphOperationEvent = {
      operationId,
      operation,
      arguments: eventRecord(payload.arguments) ?? {},
    };
    const result = await handler(event);
    await invokeCmd(CMD.AGENT_SUBMIT_TASK_GRAPH_OPERATION_RESULT, {
      operationId,
      success: true,
      resultJson: JSON.stringify(result),
    });
  } catch (error) {
    try {
      await invokeCmd(CMD.AGENT_SUBMIT_TASK_GRAPH_OPERATION_RESULT, {
        operationId,
        success: false,
        error: errorText(error),
      });
    } catch (submitError) {
      options.setError(errorText(submitError));
    }
  }
}

function parseQuestion(payload: Record<string, unknown>): TaskBuilderQuestion {
  const fallbackOptions = Array.isArray(payload.options)
    ? payload.options
        .map(eventRecord)
        .filter((option): option is Record<string, unknown> => option !== null)
        .map((option) => ({
          label: String(option.label ?? ""),
          ...(typeof option.description === "string" ? { description: option.description } : {}),
        }))
    : [];
  const questions = Array.isArray(payload.questions)
    ? payload.questions
        .map(eventRecord)
        .filter((item): item is Record<string, unknown> => item !== null)
        .map((item, index) => ({
          id: String(item.id ?? item.question_id ?? `q${index + 1}`),
          question: String(item.question ?? ""),
          options: Array.isArray(item.options)
            ? item.options
                .map(eventRecord)
                .filter((option): option is Record<string, unknown> => option !== null)
                .map((option) => ({
                  label: String(option.label ?? ""),
                  ...(typeof option.description === "string"
                    ? { description: option.description }
                    : {}),
                }))
            : [],
          allowMultiple: Boolean(item.allow_multiple),
        }))
        .filter((item) => !!item.question)
    : [];
  const normalizedQuestions =
    questions.length > 0
      ? questions
      : [
          {
            id: "q1",
            question: String(payload.question ?? ""),
            options: fallbackOptions,
            allowMultiple: Boolean(payload.allow_multiple),
          },
        ];
  return {
    questionId: String(payload.question_id ?? ""),
    question: normalizedQuestions[0]?.question ?? "",
    options: normalizedQuestions[0]?.options ?? [],
    allowMultiple: normalizedQuestions[0]?.allowMultiple ?? false,
    questions: normalizedQuestions,
  };
}

/**
 * 档位只认 sidecar 随卡下发的 `approval_mode`（面板 shell 档位管的卡才有）；不带的卡走通用按钮——
 * 若套用面板档位（缺省 always），非 shell 卡也会只剩「允许本次 / 拒绝」。
 */
export function parseApproval(payload: Record<string, unknown>): TaskBuilderApproval {
  const mode = SHELL_POLICIES.find((policy) => policy === payload.approval_mode);
  return {
    approvalId: String(payload.approval_id ?? ""),
    toolName: String(payload.tool_name ?? ""),
    toolInput: eventRecord(payload.tool_input) ?? {},
    ...(typeof payload.kind === "string" ? { kind: payload.kind } : {}),
    ...(typeof payload.timeout_seconds === "number"
      ? { timeoutSeconds: payload.timeout_seconds }
      : {}),
    ...(typeof payload.session_key === "string" ? { sessionKey: payload.session_key } : {}),
    ...(mode ? { approvalMode: mode } : {}),
    turnWideAllowed: payload.turn_wide_allowed === true,
    ...(payload.approval_scope === "single_call" ? { approvalScope: "single_call" as const } : {}),
  };
}

export function listenTaskBuilderStream(options: TaskBuilderStreamOptions): Promise<() => void> {
  return listenHostEvent(EVENT.HOST.AGENT_STREAM, (event) => {
    const payload = eventRecord(event.payload);
    if (!payload || payload[SSE_STREAM_ID_FIELD] !== options.streamId) return;
    const ctx = options.streamContext();
    if (ctx && rejectForeignThreadFrame(payload, ctx.threadId, STREAM_GUARD_SOURCE.TASK_BUILDER)) {
      return;
    }
    const type = typeof payload.type === "string" ? payload.type : "";
    const local = options.streamLocal();
    const iterationId =
      typeof payload.model_iteration_id === "string" ? payload.model_iteration_id : "";
    const iterationExtra = iterationId ? { modelIterationId: iterationId } : {};

    if (type === SSE_AGENT_EVENT.TOKEN && ctx && typeof payload.content === "string") {
      appendAssistantSegment(ctx, "assistant_final", payload.content, iterationExtra);
      ctx.scheduleSave(ctx.threadId, ctx.get().segmentsByThread[ctx.threadId] || []);
    } else if (type === SSE_AGENT_EVENT.THINKING && ctx && typeof payload.content === "string") {
      appendAssistantSegment(ctx, "thinking", payload.content, iterationExtra);
      ctx.scheduleSave(ctx.threadId, ctx.get().segmentsByThread[ctx.threadId] || []);
    } else if (type === SSE_AGENT_EVENT.TOKEN_RETRACT && ctx && iterationId) {
      retractIterationText(ctx, iterationId);
      ctx.scheduleSave(ctx.threadId, ctx.get().segmentsByThread[ctx.threadId] || []);
    } else if (type === SSE_AGENT_EVENT.TOOL_DELTA && ctx) {
      // builder 流的文本也是逐帧直写，工具入参跟着直写，否则会排到后来的文本之后。
      handleToolDelta(payload, ctx, local, { immediate: true });
      ctx.scheduleSave(ctx.threadId, ctx.get().segmentsByThread[ctx.threadId] || []);
    } else if (type === SSE_AGENT_EVENT.TOOL_START && ctx) {
      handleToolStart(payload, ctx, local);
      ctx.scheduleSave(ctx.threadId, ctx.get().segmentsByThread[ctx.threadId] || []);
    } else if (type === SSE_AGENT_EVENT.TOOL_RESULT && ctx) {
      handleToolResult(payload, ctx, local);
      ctx.scheduleSave(ctx.threadId, ctx.get().segmentsByThread[ctx.threadId] || []);
    } else if (type === SSE_AGENT_EVENT.TASK_GRAPH_OP) {
      void applyGraphOperation(payload, options);
    } else if (type === SSE_AGENT_EVENT.ASK_USER_QUESTION) {
      options.setQuestion(parseQuestion(payload));
      options.requestAttention();
    } else if (type === SSE_AGENT_EVENT.TOOL_PERMISSION_REQUEST) {
      options.setApproval(parseApproval(payload));
      options.requestAttention();
    } else if (type === SSE_TYPE_DONE) {
      options.requestAttention();
      options.settle(null);
    } else if (type === SSE_TYPE_ERROR) {
      options.requestAttention();
      options.settle(String(payload.message ?? tTasks("builder.errorFailed")));
    }
  });
}

export { createStreamLocalState };
