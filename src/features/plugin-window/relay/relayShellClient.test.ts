import { describe, expect, it, vi } from "vitest";
import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_EVENT,
  PLUGIN_WORKSPACE_METHOD,
} from "../../../generated/pluginWorkspaceProtocol";
import {
  AGENT_SEND_BRIDGE_TIMEOUT_MS,
  DEFAULT_PLUGIN_BRIDGE_TIMEOUT_MS,
} from "../../plugin-workspace/bridgeConstants";
import { PLUGIN_AGENT_LITE_ACCEPT_TIMEOUT_MS } from "../../plugin-agent-lite/constants";
import type {
  PluginWindowRelayEventPayload,
  PluginWindowRelayInvokeRequest,
  PluginWindowRelayOutcome,
} from "../../../platform/pluginWindowRelayCommands";
import { PLUGIN_WINDOW_RELAY_HOST_TIMEOUT_MS } from "./relayConstants";
import {
  relayPluginWindowMethod,
  subscribePluginWindowRelayEvents,
  unwrapRelayOutcome,
} from "./relayShellClient";

const INSTANCE = "inst-window-1";

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("relayPluginWindowMethod", () => {
  it("forwards params and the verified user_activated flag", async () => {
    const invoke = vi.fn(
      async (_request: PluginWindowRelayInvokeRequest): Promise<PluginWindowRelayOutcome> => ({
        ok: true,
        result: { run_id: "r", thread_id: "t", queued: false },
      }),
    );
    const result = await relayPluginWindowMethod(
      INSTANCE,
      PLUGIN_WORKSPACE_METHOD.AGENT_LITE_SEND,
      { message: "hi", user_activated: true },
      { invoke },
    );
    expect(result).toEqual({ run_id: "r", thread_id: "t", queued: false });
    expect(invoke).toHaveBeenCalledWith({
      instance_id: INSTANCE,
      method: PLUGIN_WORKSPACE_METHOD.AGENT_LITE_SEND,
      params: { message: "hi", user_activated: true },
      user_activated: true,
    });
  });

  it("treats a missing or non-true user_activated as false", async () => {
    const invoke = vi.fn(
      async (_request: PluginWindowRelayInvokeRequest): Promise<PluginWindowRelayOutcome> => ({
        ok: true,
      }),
    );
    await relayPluginWindowMethod(
      INSTANCE,
      PLUGIN_WORKSPACE_METHOD.ACCOUNT_BALANCE_GET,
      { user_activated: "true" },
      { invoke },
    );
    expect(invoke.mock.calls[0]?.[0]).toMatchObject({ user_activated: false });
  });

  it("returns null for an ok outcome without result", () => {
    expect(unwrapRelayOutcome({ ok: true })).toBeNull();
  });

  it("throws the relayed error with code, retryable and details", () => {
    expect(() =>
      unwrapRelayOutcome({
        ok: false,
        error: {
          code: PLUGIN_WORKSPACE_ERROR.PLUGIN_AGENT_LITE_UNAVAILABLE,
          message: "main window unavailable",
          retryable: true,
          details: { reason: "offline" },
        },
      }),
    ).toThrow(
      expect.objectContaining({
        code: PLUGIN_WORKSPACE_ERROR.PLUGIN_AGENT_LITE_UNAVAILABLE,
        message: "main window unavailable",
        retryable: true,
        details: { reason: "offline" },
      }),
    );
  });
});

describe("subscribePluginWindowRelayEvents", () => {
  it("posts only events addressed to this window's instance", async () => {
    const sink: { handler?: (payload: PluginWindowRelayEventPayload) => void } = {};
    const dispose = vi.fn();
    const post = vi.fn();
    const off = subscribePluginWindowRelayEvents(() => INSTANCE, post, {
      listen: async (next) => {
        sink.handler = next;
        return dispose;
      },
    });
    await settle();
    sink.handler?.({
      instance_id: "stale",
      event: PLUGIN_WORKSPACE_EVENT.ACCOUNT_CHANGED,
      payload: {},
    });
    sink.handler?.({
      instance_id: INSTANCE,
      event: PLUGIN_WORKSPACE_EVENT.AGENT_LITE_RUN,
      payload: { phase: "delta", text: "a" },
    });
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith(INSTANCE, PLUGIN_WORKSPACE_EVENT.AGENT_LITE_RUN, {
      phase: "delta",
      text: "a",
    });
    off();
    await settle();
    expect(dispose).toHaveBeenCalledTimes(1);
  });
});

describe("relay timeouts (contract §10 item 23)", () => {
  it("host relay waits longer than the engine accepts a run", () => {
    expect(PLUGIN_WINDOW_RELAY_HOST_TIMEOUT_MS.RUN_STARTING).toBeGreaterThan(
      PLUGIN_AGENT_LITE_ACCEPT_TIMEOUT_MS,
    );
  });

  it("host relay for send / trigger gives up before the shell bridge does", () => {
    expect(PLUGIN_WINDOW_RELAY_HOST_TIMEOUT_MS.RUN_STARTING).toBeLessThan(
      AGENT_SEND_BRIDGE_TIMEOUT_MS,
    );
  });

  it("host relay for other methods gives up before the shell bridge does", () => {
    expect(PLUGIN_WINDOW_RELAY_HOST_TIMEOUT_MS.DEFAULT).toBeLessThan(
      DEFAULT_PLUGIN_BRIDGE_TIMEOUT_MS,
    );
  });
});
