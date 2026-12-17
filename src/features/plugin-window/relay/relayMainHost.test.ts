import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_EVENT,
  PLUGIN_WORKSPACE_METHOD,
} from "../../../generated/pluginWorkspaceProtocol";
import { PLUGIN_ORIGIN_SURFACE } from "../../../entities/chat/pluginOrigin";
import { PLUGIN_WINDOW_RELAY_OP as OP } from "../../../platform/pluginWindowRelayCommands";
import type { PluginWindowRelayHandler } from "./relayHandlers";
import {
  relayAccountChangedToPluginWindows,
  relayErrorOutcome,
  relayRunEventToPluginWindow,
  startPluginWindowRelayMain,
} from "./relayMainHost";
import {
  EPOCH,
  harness,
  INSTANCE,
  OTHER_INSTANCE,
  PLUGIN,
  request,
  settle,
} from "./relayMainHostTestHarness";

let stop: (() => void) | null = null;
afterEach(() => {
  stop?.();
  stop = null;
});

describe("startPluginWindowRelayMain", () => {
  it("subscribes before reporting ready and reports offline with the same epoch", async () => {
    const h = harness();
    stop = startPluginWindowRelayMain(h.deps);
    await settle();
    expect(h.calls).toEqual([{ op: OP.READY }]);
    stop();
    stop = null;
    await settle();
    expect(h.calls).toEqual([{ op: OP.READY }, { op: OP.OFFLINE, epoch: EPOCH }]);
    expect(h.unlisten).toHaveBeenCalledTimes(1);
  });

  it("reports offline once on pagehide even if disposed afterwards", async () => {
    const h = harness();
    stop = startPluginWindowRelayMain(h.deps);
    await settle();
    h.pageHide();
    stop();
    stop = null;
    await settle();
    expect(h.calls.filter((c) => c.op === OP.OFFLINE)).toEqual([{ op: OP.OFFLINE, epoch: EPOCH }]);
  });

  it("never reports ready when disposed before the subscription lands", async () => {
    const h = harness();
    const dispose = startPluginWindowRelayMain(h.deps);
    dispose();
    await settle();
    expect(h.calls).toEqual([]);
    expect(h.unlisten).toHaveBeenCalledTimes(1);
  });

  it("disposing while ready is in flight reports offline for that epoch", async () => {
    const h = harness();
    const gate: { release?: () => void } = {};
    const base = h.deps.main;
    h.deps.main = async (req) => {
      if (req.op === OP.READY) {
        await new Promise<void>((resolve) => {
          gate.release = resolve;
        });
      }
      return base(req);
    };
    const dispose = startPluginWindowRelayMain(h.deps);
    await settle();
    expect(gate.release).toBeDefined();
    dispose();
    gate.release?.();
    await settle();
    expect(h.calls).toEqual([{ op: OP.READY }, { op: OP.OFFLINE, epoch: EPOCH }]);
  });

  it("passes host identity and grants to the handler and responds with its result", async () => {
    const handler = vi.fn<PluginWindowRelayHandler>(async () => ({ ok: 1 }));
    const h = harness(handler);
    stop = startPluginWindowRelayMain(h.deps);
    await settle();
    h.deliver(request(PLUGIN_WORKSPACE_METHOD.AGENT_LITE_THREADS_LIST));
    await settle();
    expect(handler).toHaveBeenCalledWith(
      PLUGIN_WORKSPACE_METHOD.AGENT_LITE_THREADS_LIST,
      { message: "hi" },
      {
        pluginId: PLUGIN,
        workspaceId: "float",
        instanceId: INSTANCE,
        granted: ["agent.lite"],
        userActivated: true,
        surfaceKind: PLUGIN_ORIGIN_SURFACE.WINDOW,
      },
    );
    expect(h.calls.at(-1)).toEqual({
      op: OP.RESPOND,
      relay_id: "relay-1",
      outcome: { ok: true, result: { ok: 1 } },
    });
  });

  it("answers retryable UNAVAILABLE when no handler is registered", async () => {
    const h = harness();
    stop = startPluginWindowRelayMain(h.deps);
    await settle();
    h.deliver(request(PLUGIN_WORKSPACE_METHOD.ACCOUNT_BALANCE_GET));
    await settle();
    const last = h.calls.at(-1);
    expect(last).toMatchObject({
      op: OP.RESPOND,
      outcome: {
        ok: false,
        error: { code: PLUGIN_WORKSPACE_ERROR.PLUGIN_AGENT_LITE_UNAVAILABLE, retryable: true },
      },
    });
  });

  it("relays run events only to window instances that relayed through it", async () => {
    const h = harness(async () => null);
    stop = startPluginWindowRelayMain(h.deps);
    await settle();
    expect(relayRunEventToPluginWindow(INSTANCE, { phase: "started" })).toBe(false);
    h.deliver(request(PLUGIN_WORKSPACE_METHOD.AGENT_LITE_SEND));
    await settle();
    expect(relayRunEventToPluginWindow(OTHER_INSTANCE, { phase: "started" })).toBe(false);
    expect(relayRunEventToPluginWindow(INSTANCE, { phase: "started" })).toBe(true);
    await settle();
    expect(h.calls.at(-1)).toEqual({
      op: OP.EMIT,
      event: PLUGIN_WORKSPACE_EVENT.AGENT_LITE_RUN,
      instance_id: INSTANCE,
      payload: { phase: "started" },
    });
  });

  it("lets the host pick account.changed targets and drops events after stop", async () => {
    const h = harness();
    stop = startPluginWindowRelayMain(h.deps);
    await settle();
    relayAccountChangedToPluginWindows();
    await settle();
    expect(h.calls.at(-1)).toEqual({ op: OP.EMIT, event: PLUGIN_WORKSPACE_EVENT.ACCOUNT_CHANGED });
    stop();
    stop = null;
    await settle();
    const count = h.calls.length;
    relayAccountChangedToPluginWindows();
    expect(relayRunEventToPluginWindow(INSTANCE, {})).toBe(false);
    await settle();
    expect(h.calls).toHaveLength(count);
  });
});

describe("relayErrorOutcome", () => {
  it("keeps only reason / host_error_code / field string details", () => {
    const outcome = relayErrorOutcome(
      Object.assign(new Error("nope"), {
        code: "PLUGIN_AGENT_LITE_REJECTED",
        retryable: false,
        details: { reason: "busy", field: "thread", secret: "x", host_error_code: 3 },
      }),
    );
    expect(outcome).toEqual({
      ok: false,
      error: {
        code: "PLUGIN_AGENT_LITE_REJECTED",
        message: "nope",
        retryable: false,
        details: { reason: "busy", field: "thread" },
      },
    });
  });

  it("maps code-less errors to INVALID_REQUEST without details", () => {
    expect(relayErrorOutcome("boom")).toEqual({
      ok: false,
      error: {
        code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST,
        message: "boom",
        retryable: false,
      },
    });
  });
});
