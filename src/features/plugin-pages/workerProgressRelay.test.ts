import { describe, expect, it, vi } from "vitest";
import { PLUGIN_WORKSPACE_EVENT } from "../../generated/pluginWorkspaceProtocol";
import type { PluginWorkerProgressEvent } from "../../platform/listen";
import { logger } from "../../platform/log";
import { installWorkerProgressRelay, type WorkerProgressRelayDeps } from "./workerProgressRelay";

vi.mock("../../platform/listen", () => ({ listenPluginWorkerProgressEvent: vi.fn() }));
vi.mock("../plugin-workspace/surface", () => ({ postPluginSurfaceEvent: vi.fn(() => true) }));

function progress(overrides: Partial<PluginWorkerProgressEvent> = {}): PluginWorkerProgressEvent {
  return {
    request_id: "client-1",
    plugin_id: "com.example.demo",
    worker_id: "ocr",
    instance_id: "inst-1",
    progress: 0.4,
    message: null,
    ...overrides,
  };
}

async function setup(listenError?: unknown) {
  let emit: ((event: PluginWorkerProgressEvent) => void) | null = null;
  const unlisten = vi.fn();
  const post = vi.fn<WorkerProgressRelayDeps["post"]>(() => true);
  const stop = installWorkerProgressRelay({
    listen: (handler) => {
      if (listenError !== undefined) return Promise.reject(listenError);
      emit = handler;
      return Promise.resolve(unlisten);
    },
    post,
  });
  if (listenError === undefined) await vi.waitFor(() => expect(emit).not.toBeNull());
  return { emit: (next: PluginWorkerProgressEvent) => emit?.(next), post, stop, unlisten };
}

describe("installWorkerProgressRelay", () => {
  it("posts only to the instance that started the call, with broker request_id", async () => {
    const { emit, post } = await setup();
    emit(progress({ instance_id: "inst-2", message: "half" }));
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith("inst-2", PLUGIN_WORKSPACE_EVENT.WORKER_PROGRESS, {
      request_id: "client-1",
      worker_id: "ocr",
      progress: 0.4,
      message: "half",
    });
  });

  it("does not fan out to other surfaces of the same plugin", async () => {
    const { emit, post } = await setup();
    emit(progress());
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0]?.[0]).toBe("inst-1");
  });

  it("drops malformed payloads instead of posting them", async () => {
    const { emit, post } = await setup();
    for (const bad of [
      progress({ instance_id: "" }),
      progress({ request_id: "" }),
      progress({ progress: Number.NaN }),
      progress({ instance_id: 7 as unknown as string }),
      progress({ message: 7 as unknown as string }),
    ]) {
      emit(bad);
    }
    expect(post).not.toHaveBeenCalled();
  });

  it("unsubscribes on stop", async () => {
    const { stop, unlisten } = await setup();
    stop();
    await vi.waitFor(() => expect(unlisten).toHaveBeenCalledTimes(1));
  });

  it("only logs a warning when subscribing fails", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const { post } = await setup(new Error("not in tauri"));
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
    expect(post).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
