import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_METHOD as M,
} from "../../../generated/pluginWorkspaceProtocol";
import { PLUGIN_ORIGIN_SURFACE } from "../../../entities/chat/pluginOrigin";
import type { AgentLiteRemoteEventForwarder } from "../../plugin-workspace/agentLite";
import { AGENT_CAPABILITY } from "../../plugin-workspace/agentLite/constants";
import { pluginWindowRelayHandler } from "./relayHandlers";
import type { PluginWindowRelayContext } from "./relayHandlers";

const mocks = vi.hoisted(() => ({
  handle: vi.fn(
    async (
      _method: string,
      _params: Record<string, unknown>,
      _surface: unknown,
    ): Promise<{ handled: boolean; result?: unknown }> => ({
      handled: true,
      result: { run_id: "run-1", thread_id: "thread-1", queued: false },
    }),
  ),
  forwarder: { current: null as AgentLiteRemoteEventForwarder | null },
  offForwarder: vi.fn(),
  relayRun: vi.fn(() => true),
}));

vi.mock("../../plugin-workspace/agentLite", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../plugin-workspace/agentLite")>()),
  handleAgentBridgeMethod: mocks.handle,
  installAgentLiteRemoteEventForwarder: (next: AgentLiteRemoteEventForwarder) => {
    mocks.forwarder.current = next;
    return mocks.offForwarder;
  },
}));
vi.mock("./relayMainHost", () => ({ relayRunEventToPluginWindow: mocks.relayRun }));

import {
  installPluginWindowRelayAgent,
  PLUGIN_WINDOW_RELAYED_AGENT_METHODS,
  relayAgentHandler,
} from "./relayAgentHandler";

const context: PluginWindowRelayContext = {
  pluginId: "com.example.float",
  workspaceId: "float",
  instanceId: "inst-window-1",
  granted: [AGENT_CAPABILITY.LITE],
  userActivated: false,
  surfaceKind: PLUGIN_ORIGIN_SURFACE.WINDOW,
};

beforeEach(() => {
  mocks.handle.mockClear();
  mocks.relayRun.mockClear();
  mocks.offForwarder.mockClear();
  mocks.forwarder.current = null;
});

describe("relayAgentHandler", () => {
  it("hands the bridge line the host identity and grants, no send context or capture", async () => {
    await expect(relayAgentHandler(M.AGENT_LITE_SEND, { message: "hi" }, context)).resolves.toEqual(
      { run_id: "run-1", thread_id: "thread-1", queued: false },
    );
    expect(mocks.handle).toHaveBeenCalledWith(
      M.AGENT_LITE_SEND,
      { message: "hi", user_activated: false },
      {
        origin: {
          pluginId: context.pluginId,
          instanceId: context.instanceId,
          surfaceKind: PLUGIN_ORIGIN_SURFACE.WINDOW,
        },
        capabilities: [AGENT_CAPABILITY.LITE],
      },
    );
  });

  it("overrides a self-reported user_activated with the host-verified value", async () => {
    await relayAgentHandler(M.AGENT_LITE_REVEAL, { thread_id: "t", user_activated: true }, context);
    expect(mocks.handle.mock.calls[0]?.[1]).toEqual({ thread_id: "t", user_activated: false });
    await relayAgentHandler(
      M.AGENT_LITE_REVEAL,
      { thread_id: "t" },
      {
        ...context,
        userActivated: true,
      },
    );
    expect(mocks.handle.mock.calls[1]?.[1]).toEqual({ thread_id: "t", user_activated: true });
  });

  it("rejects a method the bridge line does not handle", async () => {
    mocks.handle.mockResolvedValueOnce({ handled: false });
    await expect(relayAgentHandler(M.ACCOUNT_BALANCE_GET, {}, context)).rejects.toMatchObject({
      code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST,
    });
  });

  it("covers every relayed agent method and no account method", () => {
    expect([...PLUGIN_WINDOW_RELAYED_AGENT_METHODS].sort()).toEqual(
      [
        M.AGENT_LITE_SEND,
        M.AGENT_LITE_STOP,
        M.AGENT_LITE_THREADS_LIST,
        M.AGENT_LITE_THREADS_GET,
        M.AGENT_LITE_MODELS_LIST,
        M.AGENT_LITE_PROJECTS_LIST,
        M.AGENT_LITE_REVEAL,
        M.AGENT_TRIGGER,
      ].sort(),
    );
  });
});

describe("installPluginWindowRelayAgent", () => {
  it("registers the agent methods, forwards run events to the window, and uninstalls both", () => {
    const dispose = installPluginWindowRelayAgent();
    for (const method of PLUGIN_WINDOW_RELAYED_AGENT_METHODS) {
      expect(pluginWindowRelayHandler(method)).toBe(relayAgentHandler);
    }
    expect(pluginWindowRelayHandler(M.ACCOUNT_BALANCE_GET)).toBeUndefined();
    const payload = { run_id: "run-1", thread_id: "thread-1", phase: "started" };
    mocks.forwarder.current?.(context.instanceId, payload);
    expect(mocks.relayRun).toHaveBeenCalledWith(context.instanceId, payload);
    dispose();
    expect(mocks.offForwarder).toHaveBeenCalledTimes(1);
    for (const method of PLUGIN_WINDOW_RELAYED_AGENT_METHODS) {
      expect(pluginWindowRelayHandler(method)).toBeUndefined();
    }
  });
});
