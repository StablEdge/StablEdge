/**
 * 图执行日志文案（从 `runEngine.ts` 拆出）：每个节点的开始 / 完成 / 取消 / 超时 / 失败 /
 * 未执行都写清原因、已运行时长，超时还写出是哪一层、上限多少、上限从哪来。
 */
import { tTasks } from "../../../i18n/t";
import {
  NodeRuntimeTimeoutError,
  type NodeRuntimePolicy,
} from "../../graph-nodes/runtime/nodeRuntime";
import { describeNodeError } from "../../graph-nodes/runtime/nodeFailure";
import type { FlowCancelReason } from "./types";

const MS_PER_SECOND = 1000;
const SECONDS_DIGITS = 1;

/** 节点之外的整次运行日志用这个 nodeId。 */
export const WORKFLOW_LOG_NODE_ID = "__workflow__";

export function seconds(ms: number): string {
  return (Math.max(0, ms) / MS_PER_SECOND).toFixed(SECONDS_DIGITS);
}

function limitText(ms: number): string {
  return `${Math.round(ms / MS_PER_SECOND)}s`;
}

export function nodeStartMessage(label: string, policy: NodeRuntimePolicy): string {
  if (policy.timeoutMs === undefined) return tTasks("engine.nodeStart", { label });
  return tTasks("engine.nodeStartWithLimit", {
    label,
    limit: limitText(policy.timeoutMs),
    source: tTasks(`engine.limitSource.${policy.timeoutSource ?? "unknown"}`),
  });
}

export function nodeDoneMessage(label: string, elapsedMs: number): string {
  return tTasks("engine.nodeDone", { label, seconds: seconds(elapsedMs) });
}

export function nodeCancelledMessage(
  label: string,
  elapsedMs: number,
  reason: FlowCancelReason,
): string {
  return tTasks("engine.nodeCancelled", {
    label,
    seconds: seconds(elapsedMs),
    reason: tTasks(`engine.cancelReason.${reason}`),
  });
}

export function nodeTimeoutMessage(
  label: string,
  elapsedMs: number,
  error: NodeRuntimeTimeoutError,
): string {
  return tTasks("engine.nodeTimeout", {
    label,
    layer: tTasks(`engine.layer.${error.layer}`),
    limit: limitText(error.limitMs),
    seconds: seconds(elapsedMs),
  });
}

export function nodeFailedMessage(label: string, elapsedMs: number, error: unknown): string {
  return tTasks("engine.nodeFailed", {
    label,
    seconds: seconds(elapsedMs),
    message: describeNodeError(error),
  });
}

/** 节点状态栏里显示的错误：超时写层级与上限，其余用完整 cause 链。 */
export function nodeErrorText(error: unknown): string {
  if (error instanceof NodeRuntimeTimeoutError) {
    return tTasks("engine.timeoutError", {
      layer: tTasks(`engine.layer.${error.layer}`),
      limit: limitText(error.limitMs),
    });
  }
  return describeNodeError(error);
}

export function nodeSkippedMessage(label: string): string {
  return tTasks("engine.nodeSkipped", { label });
}

export function nodeNotRunMessage(label: string, cancelled: boolean): string {
  return tTasks(cancelled ? "engine.nodeNotRunCancelled" : "engine.nodeNotRunFailed", { label });
}

export function maxExecutionsMessage(label: string, max: number): string {
  return tTasks("engine.maxExecutions", { label, max });
}

export function flowEndMessage(
  elapsedMs: number,
  outcome: { cancelled: FlowCancelReason | null; failedLabel: string | null },
): string {
  const at = seconds(elapsedMs);
  if (outcome.cancelled) {
    return tTasks("engine.flowCancelled", {
      seconds: at,
      reason: tTasks(`engine.cancelReason.${outcome.cancelled}`),
    });
  }
  if (outcome.failedLabel !== null) {
    return tTasks("engine.flowFailed", { seconds: at, label: outcome.failedLabel });
  }
  return tTasks("engine.flowDone", { seconds: at });
}
