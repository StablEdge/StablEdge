/**
 * 结论送不回窗口时撤掉刚发起的一轮（契约第 10 节第 23 条）：按 run id 停，不按对话停；
 * 送回宿主的调用本身抛错与 `delivered: false` 同样处理。
 */
import { afterEach, describe, expect, it } from "vitest";
import { PLUGIN_WORKSPACE_METHOD } from "../../../generated/pluginWorkspaceProtocol";
import { PLUGIN_WINDOW_RELAY_OP as OP } from "../../../platform/pluginWindowRelayCommands";
import type { PluginWindowRelayHandler } from "./relayHandlers";
import { startPluginWindowRelayMain } from "./relayMainHost";
import { harness, PLUGIN, request, settle, THREAD } from "./relayMainHostTestHarness";

let stop: (() => void) | null = null;
afterEach(() => {
  stop?.();
  stop = null;
});

describe("startPluginWindowRelayMain stale runs", () => {
  it("stops a late send by its run_id when the answer is no longer delivered", async () => {
    const handler: PluginWindowRelayHandler = async () => ({
      run_id: "run-1",
      thread_id: THREAD,
      queued: false,
    });
    const h = harness(handler);
    h.setDelivered(false);
    stop = startPluginWindowRelayMain(h.deps);
    await settle();
    h.deliver(request(PLUGIN_WORKSPACE_METHOD.AGENT_LITE_SEND));
    await settle();
    expect(h.stopStaleRun).toHaveBeenCalledTimes(1);
    expect(h.stopStaleRun).toHaveBeenCalledWith(PLUGIN, "run-1");
  });

  it("stops a late trigger by its trigger_id, not by thread", async () => {
    const handler: PluginWindowRelayHandler = async () => ({
      trigger_id: "run-2",
      thread_id: THREAD,
      sent: true,
    });
    const h = harness(handler);
    h.setDelivered(false);
    stop = startPluginWindowRelayMain(h.deps);
    await settle();
    h.deliver(request(PLUGIN_WORKSPACE_METHOD.AGENT_TRIGGER));
    await settle();
    expect(h.stopStaleRun).toHaveBeenCalledTimes(1);
    expect(h.stopStaleRun).toHaveBeenCalledWith(PLUGIN, "run-2");
  });

  it("treats a respond call that throws like an undelivered answer", async () => {
    const handler: PluginWindowRelayHandler = async () => ({
      run_id: "run-3",
      thread_id: THREAD,
      queued: true,
    });
    const h = harness(handler);
    const base = h.deps.main;
    h.deps.main = async (req) => {
      if (req.op === OP.RESPOND) throw new Error("ipc closed");
      return base(req);
    };
    stop = startPluginWindowRelayMain(h.deps);
    await settle();
    h.deliver(request(PLUGIN_WORKSPACE_METHOD.AGENT_LITE_SEND));
    await settle();
    expect(h.stopStaleRun).toHaveBeenCalledWith(PLUGIN, "run-3");
  });

  it("does not stop anything when a delivered answer comes back", async () => {
    const h = harness(async () => ({ run_id: "run-4", thread_id: THREAD, queued: false }));
    stop = startPluginWindowRelayMain(h.deps);
    await settle();
    h.deliver(request(PLUGIN_WORKSPACE_METHOD.AGENT_LITE_SEND));
    await settle();
    expect(h.stopStaleRun).not.toHaveBeenCalled();
  });

  it("does not stop anything for late answers of read-only methods or failures", async () => {
    let fail = false;
    const handler: PluginWindowRelayHandler = async () => {
      if (fail) throw Object.assign(new Error("busy"), { code: "X", retryable: true });
      return { run_id: "run-5", thread_id: THREAD };
    };
    const h = harness(handler);
    h.setDelivered(false);
    stop = startPluginWindowRelayMain(h.deps);
    await settle();
    h.deliver(request(PLUGIN_WORKSPACE_METHOD.AGENT_LITE_THREADS_GET));
    fail = true;
    h.deliver(request(PLUGIN_WORKSPACE_METHOD.AGENT_TRIGGER));
    await settle();
    expect(h.stopStaleRun).not.toHaveBeenCalled();
  });
});
