import { describe, expect, it, vi } from "vitest";
import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_METHOD,
} from "../../../generated/pluginWorkspaceProtocol";
import {
  PLUGIN_SURFACE_KIND,
  defaultPluginSurfaceMethodRouter,
  type PluginSurfaceRequest,
} from "../../plugin-workspace/surface";
import { installShellChatChipRelay } from "./relayChatChip";
import type { PluginWindowRelayShellDeps } from "./relayShellClient";

const METHOD = PLUGIN_WORKSPACE_METHOD.CHAT_INSERT_CHIP;
const WINDOW_INSTANCE = "window-instance";

function request(params: Record<string, unknown>): PluginSurfaceRequest {
  return {
    envelope: {
      protocol_version: "1.0",
      instance_id: WINDOW_INSTANCE,
      nonce: "n",
      request_id: `r-${Math.random()}`,
      method: METHOD,
      params,
    },
    context: {
      pluginId: "com.example.chips",
      workspaceId: "main",
      instanceId: WINDOW_INSTANCE,
      surfaceKind: PLUGIN_SURFACE_KIND.WINDOW,
    },
  };
}

describe("installShellChatChipRelay", () => {
  it("relays chat.insert_chip with the verified gesture under the window instance", async () => {
    const invoke = vi.fn<PluginWindowRelayShellDeps["invoke"]>(async () => ({
      ok: true,
      result: { inserted: true },
    }));
    const dispose = installShellChatChipRelay(WINDOW_INSTANCE, { invoke });
    // 信封已过壳页入口改写：这里的 user_activated 就是浏览器核实后的值。
    const params = { chip: "weekly-report", label: "week 47", user_activated: true };
    await expect(defaultPluginSurfaceMethodRouter(request(params))).resolves.toEqual({
      inserted: true,
    });
    expect(invoke).toHaveBeenCalledWith({
      instance_id: WINDOW_INSTANCE,
      method: METHOD,
      params,
      user_activated: true,
    });
    dispose();
    await expect(defaultPluginSurfaceMethodRouter(request(params))).rejects.toMatchObject({
      code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST,
    });
  });

  it("passes the host's gesture refusal back to the plugin", async () => {
    const invoke = vi.fn<PluginWindowRelayShellDeps["invoke"]>(async () => ({
      ok: false,
      error: {
        code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED,
        message: "user activation required",
        retryable: false,
      },
    }));
    const dispose = installShellChatChipRelay(WINDOW_INSTANCE, { invoke });
    const params = { chip: "weekly-report", user_activated: false };
    await expect(defaultPluginSurfaceMethodRouter(request(params))).rejects.toMatchObject({
      code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED,
    });
    expect(invoke.mock.calls[0]?.[0].user_activated).toBe(false);
    dispose();
  });
});
