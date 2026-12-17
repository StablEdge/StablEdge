/**
 * `agent.lite.send` 的前端引擎（契约 §3.1）；`agent.trigger` 兼容通路也走它
 * （`thread={"kind":"current"}`，契约 §3.6）。bridge 线负责权限、界面可用性与参数形状映射。
 *
 * 一轮固定按 Agent Lite 发（`pluginOrigin` 让发送链路忽略对话档位、暂存切档与挂起边界，见
 * `stores/chatActions/pluginOriginSend`）；正文不加任何前缀，插件来源写进用户段 metadata。
 */
import { PLUGIN_ORIGIN_CHAT_MODE } from "../../entities/chat/pluginOrigin";
import { PLUGIN_AGENT_LITE_ERROR_KIND, PLUGIN_AGENT_LITE_REJECT_REASON } from "./constants";
import { PluginAgentLiteError } from "./errors";
import { liteHost } from "./liteHost";
import { enqueueRun } from "./runQueue";
import { PLUGIN_AGENT_LITE_RUN_STATUS, registerRun } from "./runRegistry";
import {
  materializeThread,
  planCreatesThread,
  planThread,
  resolveTurnModel,
} from "./threadResolution";
import type { DispatchedTurn } from "./turnDispatch";
import type { PluginAgentLiteSendRequest, PluginAgentLiteSendResult } from "./types";
import { validateSendRequest } from "./validation";

function assertSameAccount(generation: number): void {
  if (liteHost.isCurrentGeneration(generation)) return;
  throw new PluginAgentLiteError(PLUGIN_AGENT_LITE_ERROR_KIND.UNAVAILABLE, {
    reason: PLUGIN_AGENT_LITE_REJECT_REASON.ACCOUNT_SWITCHED,
  });
}

function summonFields(request: PluginAgentLiteSendRequest): Partial<DispatchedTurn> {
  const skills = request.summon?.skills ?? [];
  const capabilities = request.summon?.capabilities ?? [];
  return {
    ...(skills.length ? { explicitSkills: [...skills] } : {}),
    ...(capabilities.length
      ? { explicitCapabilities: capabilities.map(({ kind, target }) => ({ kind, target })) }
      : {}),
  };
}

/**
 * 发起一轮。对话空闲时等宿主受理后才返回 `{queued:false}`；对话正忙则排队并立即返回
 * `{queued:true}`，结果走 `agent.lite.run` 事件。被拒抛 `PluginAgentLiteError`。
 */
export async function sendPluginAgentLite(
  request: PluginAgentLiteSendRequest,
): Promise<PluginAgentLiteSendResult> {
  const content = validateSendRequest(request);
  const generation = liteHost.generation();
  const plan = await planThread(request);
  const modelKey = await resolveTurnModel(plan, request.modelKey);
  assertSameAccount(generation);
  const { origin } = request;
  const threadId = materializeThread(plan, origin.pluginId);
  request.onThreadReady?.(threadId, planCreatesThread(plan));
  const imageAttachments = await request.resolveAttachments?.(threadId);
  assertSameAccount(generation);
  const runId = liteHost.newRunId();
  const turn: DispatchedTurn = {
    content,
    chatMode: PLUGIN_ORIGIN_CHAT_MODE,
    ...liteHost.threadThinking(threadId, modelKey),
    ...summonFields(request),
    ...(imageAttachments?.length ? { imageAttachments } : {}),
    ...(request.pluginBindings?.length ? { pluginBindings: request.pluginBindings } : {}),
    pluginOrigin: {
      pluginId: origin.pluginId,
      instanceId: origin.instanceId,
      runId,
      surfaceKind: origin.surfaceKind,
    },
  };
  registerRun({
    runId,
    threadId,
    pluginId: origin.pluginId,
    instanceId: origin.instanceId,
    surfaceKind: origin.surfaceKind,
    status: PLUGIN_AGENT_LITE_RUN_STATUS.QUEUED,
  });
  const queued = await enqueueRun({
    runId,
    threadId,
    instanceId: origin.instanceId,
    turn,
    generation,
  });
  return { runId, threadId, queued };
}
