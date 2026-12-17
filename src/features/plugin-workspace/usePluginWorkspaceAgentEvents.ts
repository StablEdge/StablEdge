import { useEffect, type RefObject } from "react";
import { PLUGIN_WORKSPACE_EVENT } from "../../generated/pluginWorkspaceProtocol";
import type { PluginWorkspaceSession } from "../../generated/commands";
import type { PendingPluginCapture } from "./pluginDataBridge";
import { listenPluginWorkspaceAgentEvent } from "./pluginWorkspaceEvents";
import type { PluginSurfaceHandle } from "./surface/pluginSurfaceTypes";

/**
 * 抓图请求的有效期：插件须在此时间内经 `ui.capture_complete` 回传。必须短于宿主等附件的
 * 10 秒（`routes/plugin_workspace/capture_view.rs` 轮询 400 × 25ms），留 2 秒给宿主缩放写盘；
 * 否则宿主已经对 Agent 报超时，过期前收下的截图仍会落盘。
 */
const CAPTURE_REQUEST_TTL_MS = 8_000;

export function usePluginWorkspaceAgentEvents(
  active: PluginWorkspaceSession | null,
  surfaceRef: RefObject<PluginSurfaceHandle | null>,
  captures: Map<string, PendingPluginCapture>,
): void {
  useEffect(() => {
    if (!active) return;
    const unlisten = listenPluginWorkspaceAgentEvent((event) => {
      if (event.instanceId && event.instanceId !== active.instance_id) return;
      if (event.pluginId !== active.plugin_id || event.workspaceId !== active.workspace_id) return;
      if (event.event === PLUGIN_WORKSPACE_EVENT.HOST_CAPTURE_REQUESTED) {
        const payload = event.payload as {
          request_id?: unknown;
          provider_id?: unknown;
          thread_id?: unknown;
        };
        if (
          typeof payload.request_id !== "string" ||
          typeof payload.provider_id !== "string" ||
          typeof payload.thread_id !== "string"
        ) {
          return;
        }
        captures.set(payload.request_id, {
          providerId: payload.provider_id,
          threadId: payload.thread_id,
          expiresAt: Date.now() + CAPTURE_REQUEST_TTL_MS,
        });
        surfaceRef.current?.postEvent(PLUGIN_WORKSPACE_EVENT.HOST_CAPTURE_REQUESTED, payload);
        return;
      }
      surfaceRef.current?.postEvent(PLUGIN_WORKSPACE_EVENT.AGENT_CUSTOM, {
        event: event.event,
        payload: event.payload,
      });
    });
    return () => {
      captures.clear();
      unlisten();
    };
  }, [active, captures, surfaceRef]);
}
