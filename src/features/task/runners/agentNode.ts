/**
 * agent 节点 runner：无人值守隐藏 thread SSE（设计 §9）。
 *
 * 复用会话链路 `agent_send_message` → sidecar `/stream`（Rust 侧零改动），
 * 本 runner 作为 headless SSE 消费者：thread id 取 `task-{run_id}-{node_id}`
 * 前缀（不进会话列表、不写 chat store）；逐帧回收 token 正文 /
 * `file_output` 产物 / `harness_summary` 摘要，`done|error` 终止。
 * 审批自动裁决与 `ask_user` 短路由 sidecar `unattended_policy` 承担
 * （request 带 `unattended: true` + 权限档 + 工具白名单）。
 * 流的收发、中止与错误帧解读见 `agentStream.ts`；超时上限由节点运行时策略管（节点配置
 * `timeoutSecs`，缺省取 registry）。
 */
import type { Node } from "@xyflow/react";
import type { WorkflowNodeData } from "../../../types/workflow";
import { tTasks } from "../../../i18n/t";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { requireAccountScopeToken } from "../../../platform/accountScope";
import { resolveModelEffort, useModelStore } from "../../../stores/modelStore";
import { resolveConfigString } from "../../flow/engine/inputResolver";
import type { ExecContext } from "../../flow/engine/types";
import { AGENT_TASK_THREAD_PREFIX } from "../constants";
import type { AgentRunnerConfig } from "../nodeConfigTypes";
import { driveHiddenThread } from "./agentStream";
import { getTaskRunContext, recordAgentNodeResult } from "./runContext";

/** 摘要兜底（无 harness_summary 时取正文尾部）的字符上限。 */
const SUMMARY_FALLBACK_MAX = 500;

/**
 * 把节点的思考配置翻成请求字段。
 *
 * 三态而不是两态：sidecar 侧 `enable_thinking` 默认 `True`，字段缺省只表示"不表态、交给
 * 模型默认"，**不等于关**。所以关闭档必须显式发 `false`，否则这个开关等于没接。
 */
export function resolveThinkingWire(
  cfg: Partial<Pick<AgentRunnerConfig, "thinking" | "reasoningEffort">>,
  models: ReturnType<typeof useModelStore.getState>["models"],
  modelKey: string,
): { enableThinking?: boolean; reasoningEffort?: string } {
  if (cfg.thinking === "off") return { enableThinking: false };
  const configured = (cfg.reasoningEffort ?? "").trim();
  const reasoningEffort =
    resolveModelEffort(models, modelKey, configured ? { [modelKey]: configured } : {}) ?? undefined;
  return { enableThinking: reasoningEffort ? true : undefined, reasoningEffort };
}

export function requireAuthorizedAgentModelKey(
  configured: string | null | undefined,
  models: ReturnType<typeof useModelStore.getState>["models"],
): string {
  const modelKey = (configured ?? "").trim();
  if (!modelKey || modelKey === "auto" || !models.some((model) => model.key === modelKey)) {
    throw new Error(tTasks("runner.modelRequired"));
  }
  return modelKey;
}

export async function execAgent(
  node: Node<WorkflowNodeData>,
  _inputs: Record<string, unknown>,
  ctx: ExecContext,
): Promise<Record<string, unknown>> {
  const cfg = node.data.config as AgentRunnerConfig;
  const { runId } = getTaskRunContext();
  const threadId = `${AGENT_TASK_THREAD_PREFIX}${runId}-${node.id}`;
  const streamId = `${threadId}-stream`;
  const models = useModelStore.getState().models;
  const modelKey = requireAuthorizedAgentModelKey(cfg.modelKey, models);
  const thinking = resolveThinkingWire(cfg, models, modelKey);

  ctx.updateProgress(node.id, 10);
  // 发流前线程行必须已存在：宿主要在 thread 表上记用量分段，缺行直接拒发。
  await invokeCmd(CMD.THREAD_CREATE, {
    id: threadId,
    title: tTasks("nodeType.agent"),
    workspaceUuid: null,
    hidden: true,
    scopeToken: requireAccountScopeToken(),
  });
  const outcome = await driveHiddenThread(
    {
      threadId,
      streamId,
      prompt: resolveConfigString(cfg.prompt ?? "", ctx.outputs),
      modelKey,
      allowedTools: cfg.allowedTools ?? [],
      unattendedProfile: cfg.unattendedProfile ?? "read-only",
      ...thinking,
      signal: ctx.signal,
    },
    {
      onProgress: (progress) => ctx.updateProgress(node.id, progress),
      log: (level, message) => ctx.log(node.id, level, message),
    },
  );
  ctx.updateProgress(node.id, 90);

  const summary = outcome.summary.trim() || outcome.text.trim().slice(-SUMMARY_FALLBACK_MAX);
  recordAgentNodeResult(node.id, {
    threadRef: threadId,
    summary,
    artifacts: outcome.artifacts,
  });
  ctx.log(node.id, "info", tTasks("runner.agentDone"));
  return { trigger: true, summary };
}
