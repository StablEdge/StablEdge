import { PLUGIN_ORIGIN_SURFACE } from "../../entities/chat/pluginOrigin";
import { PLUGIN_WORKSPACE_ERROR } from "../../generated/pluginWorkspaceProtocol";
import { useChatStore } from "../../stores/chatStore";
import {
  AGENT_CAPABILITY,
  runAgentTrigger,
  type AgentBridgeSurface,
  type AgentTriggerResult,
} from "../plugin-workspace/agentLite";
import { bridgeError } from "../plugin-workspace/bridgeMessaging";
import {
  STUDIO_PREVIEW_PLUGIN_ID,
  STUDIO_PREVIEW_UNAVAILABLE_MESSAGE,
  studioPreviewTriggerHeader,
} from "./studioPreviewConstants";

/**
 * 工作室预览的 `agent.trigger`。和正式路径走同一个发送引擎（Q459 接口契约 §3.6、§10 第 1 条）：
 * 不限频、对话正忙就排队、正文不限 4096 字。预览自己的部分只有下面几条：
 *
 * - 对话按预览会话的 `epoch` 记：一次预览里第一次触发时新建对话并切过去，之后的触发都发到这个
 *   对话；重新预览（epoch 变了，含切账号后重开）另建。记在内存里，预览结束后对话保留。
 *   用户删掉了那个对话时，下次触发重新建。
 * - 来源记成预览专用的插件 id，不借用已安装的同 id 插件的身份；正文前保留预览抬头。
 * - 不带任何工作区绑定（`pluginBindings`），也不派发跳到聊天页的事件。
 * - 抓图附件（`capture_*`）预览里不支持。
 * - 预览停止后的触发一律拒绝；停止发生在一次触发的准备期间时，这一条也不再发出。
 *
 * 预览声明没声明 `agent.trigger` 由转发层（`studioPreviewForwarding`）判，走到这里的都已放行。
 */

const threadByEpoch = new Map<string, string>();

export type StudioPreviewTriggerResult = AgentTriggerResult;

export interface StudioPreviewAgentTrigger {
  trigger: (params: Record<string, unknown>) => Promise<StudioPreviewTriggerResult>;
  /** 预览界面卸载（停止、换会话）后调用；之后的触发一律拒绝。 */
  dispose: () => void;
}

export interface StudioPreviewAgentTriggerOptions {
  epoch: string;
  instanceId: string;
  /** 预览包的真实插件 id，只用于消息抬头。 */
  pluginId: string;
  onTriggered?: () => void;
}

function notActive(): Error {
  return bridgeError(
    PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_NOT_ACTIVE,
    "Studio preview is no longer active",
  );
}

function hasCapture(params: Record<string, unknown>): boolean {
  return (
    typeof params.capture_blob_id === "string" || typeof params.capture_provider_id === "string"
  );
}

export function createStudioPreviewAgentTrigger(
  options: StudioPreviewAgentTriggerOptions,
): StudioPreviewAgentTrigger {
  let disposed = false;
  const surface: AgentBridgeSurface = {
    origin: {
      pluginId: STUDIO_PREVIEW_PLUGIN_ID,
      instanceId: options.instanceId,
      surfaceKind: PLUGIN_ORIGIN_SURFACE.WORKSPACE,
    },
    capabilities: [AGENT_CAPABILITY.TRIGGER],
    sendContext: () => ({
      // 没记过传 null：新建。记过但已被用户删掉时，引擎同样按新建处理。
      anchorThreadId: threadByEpoch.get(options.epoch) ?? null,
      onThreadReady: (threadId, created) => {
        // 定模型、定对话期间预览可能已停止或换了会话：此时不再发消息。
        if (disposed) throw notActive();
        threadByEpoch.set(options.epoch, threadId);
        if (created) useChatStore.getState().switchThread(threadId);
      },
    }),
  };
  const trigger = async (params: Record<string, unknown>) => {
    if (disposed) throw notActive();
    if (hasCapture(params)) {
      throw bridgeError(
        PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED,
        STUDIO_PREVIEW_UNAVAILABLE_MESSAGE,
      );
    }
    const result = await runAgentTrigger(params, surface, {
      header: studioPreviewTriggerHeader(options.pluginId),
      stayOnPage: true,
    });
    options.onTriggered?.();
    return result;
  };
  return {
    trigger,
    dispose: () => {
      disposed = true;
    },
  };
}
