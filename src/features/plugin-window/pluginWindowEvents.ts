import { PLUGIN_WORKSPACE_EVENT } from "../../generated/pluginWorkspaceProtocol";
import type { PluginWindowChangedPayload } from "../../platform/pluginWindows";
import { broadcastPluginSurfaceEvent } from "../plugin-workspace/surface";
import { PLUGIN_WINDOW_STATE } from "./constants";

export interface PluginWindowBridgeEvent {
  event: string;
  payload: Record<string, unknown>;
}

/**
 * 宿主事件 `plugin_window_changed` → bridge 事件（方案 §5）。handle 是不透明串，
 * 不含 label / token，可以原样给插件。
 */
export function pluginWindowBridgeEvent(
  change: PluginWindowChangedPayload,
): PluginWindowBridgeEvent | null {
  switch (change.state) {
    case PLUGIN_WINDOW_STATE.OPENED:
      return {
        event: PLUGIN_WORKSPACE_EVENT.WINDOW_OPENED,
        payload: { window_id: change.window_id, window_handle: change.handle },
      };
    case PLUGIN_WINDOW_STATE.CLOSED:
      return {
        event: PLUGIN_WORKSPACE_EVENT.WINDOW_CLOSED,
        payload: {
          window_id: change.window_id,
          window_handle: change.handle,
          reason: change.reason ?? null,
        },
      };
    case PLUGIN_WINDOW_STATE.FOCUSED:
    case PLUGIN_WINDOW_STATE.BLURRED:
      return {
        event: PLUGIN_WORKSPACE_EVENT.WINDOW_FOCUS_CHANGED,
        payload: {
          window_handle: change.handle,
          focused: change.state === PLUGIN_WINDOW_STATE.FOCUSED,
        },
      };
    default:
      return null;
  }
}

/**
 * 每个窗口都是独立的 JS 环境：本窗口只把事件发给本窗口里同插件的存活 surface，
 * 其它窗口各自监听、各自转发。返回送达的实例数。
 */
export function broadcastPluginWindowChange(change: PluginWindowChangedPayload): number {
  const mapped = pluginWindowBridgeEvent(change);
  if (!mapped) return 0;
  return broadcastPluginSurfaceEvent(change.plugin_id, mapped.event, mapped.payload);
}
