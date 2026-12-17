import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_METHOD as M,
} from "../../generated/pluginWorkspaceProtocol";
import type { PluginWindowBootstrap } from "../../platform/pluginWindows";
import type { AvailablePluginWorkspace } from "../plugin-workspace/pluginWorkspaceCatalog";
import type { PluginSurfaceRequest } from "../plugin-workspace/surface";
import { createPluginWindowBridgeHandler } from "./pluginWindowBridgeHandler";

const mocks = vi.hoisted(() => ({ relay: vi.fn(async () => ({ relayed: true })) }));

vi.mock("./relay/relayShellClient", () => ({ relayPluginWindowMethod: mocks.relay }));
vi.mock("../../platform/pluginIdentity", () => ({ readPluginHostIdentity: async () => undefined }));
vi.mock("../plugin-workspace/pluginWorkspaceLabels", () => ({
  loadPluginMessages: async () => ({ locale: "zh-CN", messages: {} }),
}));

const INSTANCE = "inst-window-1";

const bootstrap = {
  plugin_id: "com.example.float",
  workspace_id: "float",
  title: "Float",
  session: { instance_id: INSTANCE, nonce: "n", url: "https://x/", expires_at: "2099-01-01" },
} as unknown as PluginWindowBootstrap;

const definition = {
  workspace: { default_placement: "right" },
  capabilities: [
    "ui.window",
    "agent.lite",
    "agent.trigger",
    "agent.context",
    "agent.events",
    "account.balance",
  ],
} as unknown as AvailablePluginWorkspace;

function handler() {
  return createPluginWindowBridgeHandler({
    bootstrap,
    definition,
    pendingWorkerRequests: new Set(),
    language: () => "zh-CN",
    isDark: () => false,
    filesLabels: () => ({ exportTitle: "", openTitle: "", allowedFilesFilter: "" }),
    onTitle: () => undefined,
  });
}

function call(method: string, params: Record<string, unknown> = {}) {
  return handler()({ envelope: { method, params } } as unknown as PluginSurfaceRequest);
}

beforeEach(() => mocks.relay.mockClear());

describe("plugin window bridge relay routing (Q459)", () => {
  it.each([
    M.AGENT_LITE_SEND,
    M.AGENT_LITE_REVEAL,
    M.AGENT_TRIGGER,
    M.ACCOUNT_BALANCE_GET,
    M.ACCOUNT_USAGE_GET,
  ])("relays %s through the host with the window instance", async (method) => {
    const params = { user_activated: true };
    await expect(call(method, params)).resolves.toEqual({ relayed: true });
    expect(mocks.relay).toHaveBeenCalledWith(INSTANCE, method, params);
  });

  it("still denies the agent methods that are not relayed", async () => {
    await expect(call(M.CONTEXT_PUBLISH)).rejects.toMatchObject({
      code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED,
    });
    expect(mocks.relay).not.toHaveBeenCalled();
  });

  it("hands out agent.lite / agent.trigger but no other agent.* grant", async () => {
    const ready = (await call(M.BRIDGE_READY)) as { granted_permissions: string[] };
    expect(ready.granted_permissions).toEqual([
      "ui.window",
      "agent.lite",
      "agent.trigger",
      "account.balance",
    ]);
  });
});
