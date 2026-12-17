/**
 * 任务运行上下文（模块级注入，模式沿用 flow engine 的 `startInputs`）。
 *
 * `executeFlow` 的 runner 签名不携带任务级信息（taskId / runId），而
 * `task_node_exec_script` / agent 隐藏 thread 需要它们定位脚本、拼
 * thread id 与记日志；由 `runTask.ts` 在每次运行前 `setTaskRunContext`，
 * 各 runner 查表取用。
 *
 * 同时收集节点级执行结果：script 节点的 stdout / stderr / exitCode 与
 * agent 节点的 threadRef / summary / artifacts——失败节点在 engine 里只留
 * error message，run 记录需要完整输出（设计 §5.3 节点级记录），故 runner
 * 无论成败先登记结果再抛错。
 */
import type { TaskNodeExecResult, TaskRunArtifact } from "../types";

interface TaskRunContext {
  taskId: string;
  runId: string;
}

/** agent 节点的节点级回收物（设计 §9.1：threadRef / summary / artifacts）。 */
export interface AgentNodeResult {
  threadRef: string;
  summary: string;
  artifacts: TaskRunArtifact[];
}

let current: TaskRunContext | null = null;
let nodeResults = new Map<string, TaskNodeExecResult>();
let agentResults = new Map<string, AgentNodeResult>();

/** 每次运行前由 `runTask.ts` 调用；同时清空上一轮节点结果。 */
export function setTaskRunContext(ctx: TaskRunContext): void {
  current = ctx;
  nodeResults = new Map();
  agentResults = new Map();
}

export function getTaskRunContext(): TaskRunContext {
  if (!current) {
    throw new Error("任务运行上下文未注入（runTask 未调用 setTaskRunContext）");
  }
  return current;
}

export function recordNodeExecResult(nodeId: string, result: TaskNodeExecResult): void {
  nodeResults.set(nodeId, result);
}

export function getNodeExecResult(nodeId: string): TaskNodeExecResult | undefined {
  return nodeResults.get(nodeId);
}

export function recordAgentNodeResult(nodeId: string, result: AgentNodeResult): void {
  agentResults.set(nodeId, result);
}

export function getAgentNodeResult(nodeId: string): AgentNodeResult | undefined {
  return agentResults.get(nodeId);
}
