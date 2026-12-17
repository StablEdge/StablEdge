import { PLUGIN_WORKSPACE_ERROR } from "../../../generated/pluginWorkspaceProtocol";
import {
  MAX_PLUGIN_BRIDGE_REQUESTS_PER_WINDOW,
  MAX_PLUGIN_BRIDGE_SEEN_REQUEST_IDS,
  PLUGIN_BRIDGE_RATE_WINDOW_MS,
} from "../bridgeConstants";
import { bridgeError } from "../bridgeMessaging";

/**
 * 单个 surface 实例的入站闸门：request_id 去重 + 滑动窗口限流。
 * 每个 instance 一份；换 instance 时调用方新建或 `reset()`。
 */
export interface BridgeRequestGate {
  /** 放行返回 null；否则返回要回给插件的错误。 */
  admit: (requestId: string, now?: number) => Error | null;
  reset: () => void;
}

export function createBridgeRequestGate(): BridgeRequestGate {
  const seen = new Set<string>();
  let times: number[] = [];
  return {
    admit(requestId, now = Date.now()) {
      if (seen.has(requestId)) {
        return bridgeError(
          PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST,
          "Duplicate request id",
        );
      }
      seen.add(requestId);
      if (seen.size > MAX_PLUGIN_BRIDGE_SEEN_REQUEST_IDS) {
        const oldest = seen.values().next().value;
        if (oldest) seen.delete(oldest);
      }
      times = times.filter((time) => now - time < PLUGIN_BRIDGE_RATE_WINDOW_MS);
      if (times.length >= MAX_PLUGIN_BRIDGE_REQUESTS_PER_WINDOW) {
        return bridgeError(
          PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_RATE_LIMITED,
          "Bridge rate limit exceeded",
        );
      }
      times.push(now);
      return null;
    },
    reset() {
      seen.clear();
      times = [];
    },
  };
}
