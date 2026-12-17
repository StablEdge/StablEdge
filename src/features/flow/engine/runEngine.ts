/**
 * Flow 通用图执行主循环。
 *
 * 串联 `topology` / `inputResolver` / 注入的 runner 表，按拓扑顺序逐个跑
 * 节点。语义保持原状：
 * - skipNodeIds 中的节点直接复用其 `outputData` 作为下游输入。
 * - 任意节点失败立即 break；未跑完的下游不会再触发，收尾时补记 skipped（失败）
 *   或 cancelled（取消），运行记录里不会留下「从没出现」的节点。
 * - 日志文案见 `runEngineLog.ts`：原因、耗时、超时层级与上限。
 *
 * 与旧版唯一差异（泛化点）：runner 表与"节点跑完后的场景钩子"不再由本
 * 文件 import——媒体归档等场景语义经 [`FlowRunHooks`] 由场景域注入，
 * Flow 域不 import 任何场景代码（设计 §4.3 规则 1）。
 */
import type { Edge, Node } from "@xyflow/react";
import type { WorkflowEdgeData, WorkflowNodeData } from "../../../types/workflow";
import {
  executeNodeWithPolicy,
  NodeRuntimeCancelledError,
  NodeRuntimeTimeoutError,
  type NodeRunRecord,
  type NodeRuntimePolicy,
} from "../../graph-nodes/runtime/nodeRuntime";
import { resolveNodeRuntimePolicy } from "../../graph-nodes/runtime/policyRegistry";
import { topoSort } from "./topology";
import { resolveInputs } from "./inputResolver";
import {
  flowEndMessage,
  maxExecutionsMessage,
  nodeCancelledMessage,
  nodeDoneMessage,
  nodeErrorText,
  nodeFailedMessage,
  nodeNotRunMessage,
  nodeSkippedMessage,
  nodeStartMessage,
  nodeTimeoutMessage,
  WORKFLOW_LOG_NODE_ID,
} from "./runEngineLog";
import type {
  ExecContext,
  ExecLog,
  FlowCancelReason,
  FlowExecutionResult,
  NodeExecutor,
} from "./types";

/** 场景域注入点：runner 表 + 未登记类型 fallback + 节点后置钩子。 */
export interface FlowRunHooks {
  /** Both Task and Flow execute through the same policy wrapper. */
  container?: "flow" | "task";
  /** nodeType → runner 查表（场景域组装：通用节点 + 本域节点包）。 */
  executors: Record<string, NodeExecutor>;
  /** 未登记节点类型的 fallback runner。 */
  fallback: NodeExecutor;
  /**
   * 节点成功后的可选场景钩子（如视频创作域的媒体产物归档），返回值
   * 替换该节点最终输出。不设置时输出原样透传。
   */
  postNode?: (args: {
    nodeId: string;
    nodeType: string;
    label: string;
    config: Record<string, unknown>;
    result: Record<string, unknown>;
  }) => Promise<Record<string, unknown>>;
  /** NodeSpec execution cap. DAG runs once; this also guards future loop planners. */
  maxExecutionsOf?: (nodeType: string) => number | undefined;
  policyOf?: (nodeType: string, config: Record<string, unknown>) => NodeRuntimePolicy | undefined;
  onNodeRecord?: (record: NodeRunRecord) => void;
}

export interface FlowRunOptions {
  startInputs?: Record<string, unknown>;
  skipNodeIds?: ReadonlySet<string>;
  /** 已取消时的原因（只用于日志）；缺省按用户取消。 */
  cancelReason?: () => FlowCancelReason;
}

export async function executeFlow(
  nodes: Node<WorkflowNodeData>[],
  edges: Edge<WorkflowEdgeData>[],
  cancelled: () => boolean,
  updateStatus: (nodeId: string, status: string, extra?: Partial<WorkflowNodeData>) => void,
  updateProgress: (nodeId: string, pct: number) => void,
  log: ExecLog,
  hooks: FlowRunHooks,
  opts?: FlowRunOptions,
): Promise<FlowExecutionResult> {
  const skipNodeIds = opts?.skipNodeIds;
  const order = topoSort(nodes, edges);
  const outputs = new Map<string, Record<string, unknown>>();
  const activePortsByNode = new Map<string, ReadonlySet<string>>();
  const skippedNodeIds = new Set<string>();
  const executionCounts = new Map<string, number>();
  /** 已有终态（跑过或判定跳过）的节点；收尾时余下的就是「没执行」。 */
  const settled = new Set<string>();
  const flowStarted = Date.now();
  const cancelReasonOf = () => opts?.cancelReason?.() ?? "task_cancel";
  let stopped: "cancelled" | "failed" | null = null;
  let failedNodeId: string | undefined;
  const ctx: ExecContext = {
    outputs,
    cancelled,
    updateStatus,
    updateProgress,
    log,
    startInputs: opts?.startInputs ?? {},
    runSubflow: (subNodes, subEdges, options) =>
      executeFlow(
        subNodes,
        subEdges,
        cancelled,
        (nodeId, status, extra) => updateStatus(`${options.scope}/${nodeId}`, status, extra),
        (nodeId, pct) => updateProgress(`${options.scope}/${nodeId}`, pct),
        (nodeId, level, message) => log(`${options.scope}/${nodeId}`, level, message),
        hooks,
        { startInputs: options.startInputs, cancelReason: opts?.cancelReason },
      ),
  };

  if (skipNodeIds && skipNodeIds.size > 0) {
    for (const nid of skipNodeIds) {
      const n = nodes.find((nd) => nd.id === nid);
      if (n && Object.keys(n.data.outputData).length > 0) {
        outputs.set(nid, n.data.outputData as Record<string, unknown>);
      }
    }
  }

  for (const nodeId of order) {
    if (cancelled()) {
      stopped = "cancelled";
      break;
    }
    if (skipNodeIds?.has(nodeId)) continue;

    const node = nodes.find((n) => n.id === nodeId);
    if (!node) continue;
    const nodeType = node.data.nodeType;
    const label = node.data.label;
    const incoming = edges.filter((edge) => edge.target === nodeId);
    const hasActiveIncoming = incoming.some((edge) => {
      if (skippedNodeIds.has(edge.source)) return false;
      const activePorts = activePortsByNode.get(edge.source);
      const sourcePort = edge.data?.sourcePort ?? edge.sourceHandle ?? "";
      return !activePorts || activePorts.has(sourcePort);
    });
    settled.add(nodeId);
    if (incoming.length > 0 && !hasActiveIncoming) {
      skippedNodeIds.add(nodeId);
      updateStatus(nodeId, "skipped", { progress: 0, inputData: {}, outputData: {} });
      log(nodeId, "info", nodeSkippedMessage(label));
      continue;
    }
    const inputs = resolveInputs(nodeId, edges, outputs);
    const policy =
      hooks.policyOf?.(nodeType, node.data.config) ??
      resolveNodeRuntimePolicy(nodeType, node.data.config);

    log(nodeId, "info", nodeStartMessage(label, policy));
    updateStatus(nodeId, "running", { progress: 0, inputData: inputs, error: null });
    const executor = hooks.executors[nodeType] ?? hooks.fallback;
    const executionCount = (executionCounts.get(nodeId) ?? 0) + 1;
    executionCounts.set(nodeId, executionCount);
    const maxExecutions = hooks.maxExecutionsOf?.(nodeType);
    if (maxExecutions !== undefined && executionCount > maxExecutions) {
      const msg = maxExecutionsMessage(label, maxExecutions);
      updateStatus(nodeId, "error", { error: msg });
      log(nodeId, "error", msg);
      failedNodeId = nodeId;
      stopped = "failed";
      break;
    }

    const t0 = Date.now();
    try {
      let result = await executeNodeWithPolicy({
        nodeId,
        nodeType,
        container: hooks.container ?? "flow",
        policy,
        cancelled,
        execute: (signal) => executor(node, inputs, { ...ctx, signal }),
        onRecord: hooks.onNodeRecord,
      });
      if (cancelled()) {
        // 节点自己正常返回了，但运行已被取消：结果不用，节点记成取消而不是停在 running。
        const elapsed = Date.now() - t0;
        updateStatus(nodeId, "cancelled", { error: null, durationMs: elapsed });
        log(nodeId, "info", nodeCancelledMessage(label, elapsed, cancelReasonOf()));
        stopped = "cancelled";
        break;
      }

      if (hooks.postNode) {
        result = await hooks.postNode({
          nodeId,
          nodeType,
          label,
          config: node.data.config,
          result,
        });
      }

      const rawActivePorts = result.__activePorts;
      if (Array.isArray(rawActivePorts)) {
        activePortsByNode.set(
          nodeId,
          new Set(rawActivePorts.filter((port): port is string => typeof port === "string")),
        );
      }
      const publicResult = { ...result };
      delete publicResult.__activePorts;
      result = publicResult;
      outputs.set(nodeId, result);
      const elapsed = Date.now() - t0;
      updateStatus(nodeId, "success", {
        progress: 100,
        passCount: 1,
        durationMs: elapsed,
        outputData: result,
        lastRunConfigJSON: JSON.stringify(node.data.config),
      });
      log(nodeId, "info", nodeDoneMessage(label, elapsed));
    } catch (err) {
      const elapsed = Date.now() - t0;
      if (err instanceof NodeRuntimeCancelledError || cancelled()) {
        updateStatus(nodeId, "cancelled", { error: null, durationMs: elapsed });
        log(nodeId, "info", nodeCancelledMessage(label, elapsed, cancelReasonOf()));
        stopped = "cancelled";
        break;
      }
      const timedOut = err instanceof NodeRuntimeTimeoutError;
      updateStatus(nodeId, timedOut ? "timeout" : "error", {
        error: nodeErrorText(err),
        durationMs: elapsed,
      });
      log(
        nodeId,
        "error",
        timedOut ? nodeTimeoutMessage(label, elapsed, err) : nodeFailedMessage(label, elapsed, err),
      );
      failedNodeId = nodeId;
      stopped = "failed";
      break;
    }
  }

  if (stopped !== null) {
    for (const nodeId of order) {
      if (settled.has(nodeId) || skipNodeIds?.has(nodeId)) continue;
      const pending = nodes.find((n) => n.id === nodeId);
      if (!pending) continue;
      const wasCancelled = stopped === "cancelled";
      updateStatus(nodeId, wasCancelled ? "cancelled" : "skipped", { progress: 0, error: null });
      log(nodeId, "info", nodeNotRunMessage(pending.data.label, wasCancelled));
    }
  }
  const failedLabel =
    failedNodeId === undefined
      ? null
      : (nodes.find((n) => n.id === failedNodeId)?.data.label ?? failedNodeId);
  log(
    WORKFLOW_LOG_NODE_ID,
    stopped === "failed" ? "error" : "info",
    flowEndMessage(Date.now() - flowStarted, {
      cancelled: stopped === "cancelled" ? cancelReasonOf() : null,
      failedLabel,
    }),
  );
  return { outputs, failedNodeId, cancelled: cancelled() };
}
