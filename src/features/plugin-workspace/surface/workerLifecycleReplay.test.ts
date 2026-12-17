import { describe, expect, it, vi } from "vitest";

import type { PluginWorkerLifecycleState } from "../../../generated/commands";
import { PLUGIN_WORKSPACE_EVENT } from "../../../generated/pluginWorkspaceProtocol";
import { createWorkerLifecycleReplay } from "./workerLifecycleReplay";

const INSTANCE = "instance-replay";
const LIFECYCLE = PLUGIN_WORKSPACE_EVENT.WORKER_LIFECYCLE_CHANGED;
const QUARANTINED: PluginWorkerLifecycleState = {
  worker_id: "ocr",
  state: "quarantined",
  error_code: "PLUGIN_WORKER_QUARANTINED",
};
const READY: PluginWorkerLifecycleState = { worker_id: "main", state: "ready", error_code: null };

function deferred() {
  let resolve: (states: PluginWorkerLifecycleState[]) => void = () => {};
  const promise = new Promise<PluginWorkerLifecycleState[]>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("createWorkerLifecycleReplay", () => {
  it("posts every delivered state to this instance after bridge.ready", async () => {
    const post = vi.fn();
    const fetchReplay = vi.fn(() => Promise.resolve([READY, QUARANTINED]));
    const replay = createWorkerLifecycleReplay(INSTANCE, post, fetchReplay);
    replay.afterBridgeReady(() => true);
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    expect(fetchReplay).toHaveBeenCalledWith(INSTANCE);
    expect(post).toHaveBeenNthCalledWith(1, LIFECYCLE, READY);
    expect(post).toHaveBeenNthCalledWith(2, LIFECYCLE, QUARANTINED);
  });

  it("does not overwrite a worker that got a live event while the replay was in flight", async () => {
    const post = vi.fn();
    const pending = deferred();
    const replay = createWorkerLifecycleReplay(INSTANCE, post, () => pending.promise);
    replay.afterBridgeReady(() => true);
    const live = { worker_id: "ocr", state: "ready", error_code: null };
    replay.postEvent(LIFECYCLE, live);
    pending.resolve([READY, QUARANTINED]);
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    expect(post).toHaveBeenNthCalledWith(1, LIFECYCLE, live);
    expect(post).toHaveBeenNthCalledWith(2, LIFECYCLE, READY);
  });

  it("drops the result of an earlier round and of an instance that is gone", async () => {
    const post = vi.fn();
    const first = deferred();
    const second = deferred();
    const fetchReplay = vi
      .fn<(id: string) => Promise<PluginWorkerLifecycleState[]>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const replay = createWorkerLifecycleReplay(INSTANCE, post, fetchReplay);
    replay.afterBridgeReady(() => true);
    replay.afterBridgeReady(() => false);
    first.resolve([QUARANTINED]);
    second.resolve([QUARANTINED]);
    await Promise.all([first.promise, second.promise]);
    await new Promise((done) => setTimeout(done, 0));
    expect(post).not.toHaveBeenCalled();
  });

  it("swallows a failed fetch and still passes other events through", async () => {
    const post = vi.fn();
    const replay = createWorkerLifecycleReplay(INSTANCE, post, () =>
      Promise.reject(new Error("PLUGIN_WORKSPACE_SESSION_EXPIRED")),
    );
    replay.afterBridgeReady(() => true);
    replay.postEvent("host.theme_changed", { theme: "dark" });
    await new Promise((done) => setTimeout(done, 0));
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith("host.theme_changed", { theme: "dark" });
  });
});
