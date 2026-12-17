/**
 * agent 节点的隐藏 thread 流（从 `agentNode.ts` 拆出）：发一条无人值守消息并聚合 SSE 帧
 * 直至 done / error / 被运行时中止。
 *
 * - 超时与取消只认运行时给的 `signal`（节点策略的超时上限来自节点配置或 registry），
 *   不再自己另起计时器；中止时向宿主发 abort，原因写进日志。
 * - `done` 带 `reason=aborted`：本任务发起的中止沿用运行时的原因；不是本任务发起的
 *   （宿主自己停了这一轮）记成取消，而不是当成功。
 * - 错误帧的 code / HTTP 状态 / 超时层级 / 上限 / 已运行时长原样写日志；服务端某层超时
 *   转成带层级的 `NodeRuntimeTimeoutError`。
 */
import { startAgentStream } from "../../../api/agent/startAgentStream";
import { tTasks } from "../../../i18n/t";
import { CMD } from "../../../platform/commands";
import {
  EVENT,
  SSE_AGENT_EVENT,
  SSE_REASON_ABORTED,
  SSE_REASON_FIELD,
  SSE_STREAM_ID_FIELD,
  SSE_TYPE_DONE,
  SSE_TYPE_ERROR,
} from "../../../platform/events";
import { invokeCmd } from "../../../platform/invoke";
import { listenHostEvent } from "../../../platform/listen";
import { logger } from "../../../platform/log";
import { rejectForeignThreadFrame, STREAM_GUARD_SOURCE } from "../../../platform/streamFrameGuard";
import {
  formatNodeErrorFrame,
  readNodeErrorFrame,
  serverTimeoutOf,
} from "../../graph-nodes/runtime/nodeFailure";
import {
  NodeRuntimeCancelledError,
  nodeAbortReasonOf,
} from "../../graph-nodes/runtime/nodeRuntime";
import type { TaskRunArtifact, UnattendedProfile } from "../types";

/** 收到正文 token 后报的进度。 */
const PROGRESS_STREAMING = 50;

export interface HiddenThreadRequest {
  threadId: string;
  streamId: string;
  prompt: string;
  modelKey: string;
  allowedTools: string[];
  unattendedProfile: UnattendedProfile;
  reasoningEffort?: string;
  enableThinking?: boolean;
  /** 运行时给的中止信号（超时或取消）；`reason` 是 NodeRuntime 的错误对象。 */
  signal?: AbortSignal;
}

export interface HiddenThreadHooks {
  onProgress: (progress: number) => void;
  log: (level: "info" | "warn" | "error", message: string) => void;
}

export interface AgentStreamOutcome {
  text: string;
  summary: string;
  artifacts: TaskRunArtifact[];
}

type Ending = { kind: "done" } | { kind: "failed"; error: Error };

function abortedError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new NodeRuntimeCancelledError();
}

/** 服务端错误帧 → 抛给运行时的错误：某层超时记 timeout，其余带 code / 状态的普通错误。 */
function frameError(evt: Record<string, unknown>, hooks: HiddenThreadHooks): Error {
  const frame = readNodeErrorFrame(evt);
  hooks.log("error", tTasks("runner.agentStreamError", { detail: formatNodeErrorFrame(frame) }));
  const timeout = serverTimeoutOf(frame);
  if (timeout) return timeout;
  return Object.assign(new Error(frame.message || tTasks("runner.agentFailed")), {
    ...(frame.code ? { code: frame.code } : {}),
    ...(frame.status === null ? {} : { httpStatus: frame.status }),
  });
}

export async function driveHiddenThread(
  req: HiddenThreadRequest,
  hooks: HiddenThreadHooks,
): Promise<AgentStreamOutcome> {
  const { signal } = req;
  if (signal?.aborted) throw abortedError(signal);
  const textParts: string[] = [];
  const artifacts: TaskRunArtifact[] = [];
  let summary = "";

  let settle: (ending: Ending) => void = () => {};
  const finished = new Promise<Ending>((resolve) => {
    settle = resolve;
  });

  const unlisten = await listenHostEvent(EVENT.HOST.AGENT_STREAM, (event) => {
    const evt = event.payload as Record<string, unknown> | null;
    if (!evt || evt[SSE_STREAM_ID_FIELD] !== req.streamId) return;
    if (rejectForeignThreadFrame(evt, req.threadId, STREAM_GUARD_SOURCE.TASK_AGENT_NODE)) return;
    const type = (evt.type as string) || "";
    if (type === SSE_AGENT_EVENT.TOKEN && typeof evt.content === "string") {
      textParts.push(evt.content);
      hooks.onProgress(PROGRESS_STREAMING);
    } else if (type === SSE_AGENT_EVENT.FILE_OUTPUT) {
      artifacts.push({
        fileName: (evt.file_name as string) || "",
        storedPath: (evt.stored_path as string) || "",
      });
    } else if (type === SSE_AGENT_EVENT.HARNESS_SUMMARY && typeof evt.summary === "string") {
      summary = evt.summary;
    } else if (type === SSE_TYPE_DONE) {
      if (evt[SSE_REASON_FIELD] !== SSE_REASON_ABORTED) {
        settle({ kind: "done" });
      } else if (signal?.aborted) {
        settle({ kind: "failed", error: abortedError(signal) });
      } else {
        hooks.log("warn", tTasks("runner.agentAbortedByHost"));
        settle({ kind: "failed", error: new NodeRuntimeCancelledError() });
      }
    } else if (type === SSE_TYPE_ERROR) {
      settle({ kind: "failed", error: frameError(evt, hooks) });
    }
  });

  const onAbort = () => {
    const reason = nodeAbortReasonOf(signal);
    hooks.log(
      "warn",
      tTasks("runner.agentStopping", { reason: tTasks(`engine.abortReason.${reason}`) }),
    );
    // 原因随请求下发：宿主把被停的那一轮记成任务超时 / 任务取消，而不是用户停止。
    invokeCmd(CMD.AGENT_ABORT_STREAM, { streamId: req.streamId, reason }).catch((e) =>
      logger.warn("task agent node abort failed:", e),
    );
    if (signal) settle({ kind: "failed", error: abortedError(signal) });
  };

  try {
    signal?.addEventListener("abort", onAbort, { once: true });
    await startAgentStream({
      message: req.prompt,
      thread_id: req.threadId,
      stream_id: req.streamId,
      model_key: req.modelKey,
      chat_mode: "agent",
      unattended: true,
      unattended_profile: req.unattendedProfile,
      allowed_tools: req.allowedTools,
      enable_thinking: req.enableThinking,
      reasoning_effort: req.reasoningEffort,
    });

    const ending = await finished;
    if (ending.kind === "failed") throw ending.error;
    return { text: textParts.join(""), summary, artifacts };
  } finally {
    signal?.removeEventListener("abort", onAbort);
    unlisten();
  }
}
