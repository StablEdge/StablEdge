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
import { installShellProfileStatusRelay } from "./relayProfileStatus";
import type { PluginWindowRelayShellDeps } from "./relayShellClient";

const METHOD = PLUGIN_WORKSPACE_METHOD.PROFILE_SET_STATUS;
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
      pluginId: "com.example.status",
      workspaceId: "main",
      instanceId: WINDOW_INSTANCE,
      surfaceKind: PLUGIN_SURFACE_KIND.WINDOW,
    },
  };
}

describe("installShellProfileStatusRelay", () => {
  it("relays profile.set_status to the main window under the window instance", async () => {
    const invoke = vi.fn<PluginWindowRelayShellDeps["invoke"]>(async () => ({
      ok: true,
      result: {},
    }));
    const dispose = installShellProfileStatusRelay(WINDOW_INSTANCE, { invoke });
    const params = { item_id: "sync", text: "3 new" };
    await expect(defaultPluginSurfaceMethodRouter(request(params))).resolves.toEqual({});
    // 身份由宿主按窗口会话填：请求里只有实例、方法与原样参数。
    expect(invoke).toHaveBeenCalledWith({
      instance_id: WINDOW_INSTANCE,
      method: METHOD,
      params,
      user_activated: false,
    });
    dispose();
    await expect(defaultPluginSurfaceMethodRouter(request(params))).rejects.toMatchObject({
      code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST,
    });
  });

  it("passes the main window's refusal back to the plugin", async () => {
    const invoke = vi.fn<PluginWindowRelayShellDeps["invoke"]>(async () => ({
      ok: false,
      error: {
        code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_RATE_LIMITED,
        message: "profile status updated too frequently",
        retryable: true,
      },
    }));
    const dispose = installShellProfileStatusRelay(WINDOW_INSTANCE, { invoke });
    await expect(
      defaultPluginSurfaceMethodRouter(request({ item_id: "sync", text: "x" })),
    ).rejects.toMatchObject({
      code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_RATE_LIMITED,
      retryable: true,
    });
    dispose();
  });
});
