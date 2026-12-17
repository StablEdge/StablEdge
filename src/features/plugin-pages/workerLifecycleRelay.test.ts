import { describe, expect, it, vi } from "vitest";
import { PLUGIN_WORKSPACE_EVENT } from "../../generated/pluginWorkspaceProtocol";
import type { PluginWorkerLifecycleEvent } from "../../platform/listen";
import { PLUGIN_SURFACE_KIND } from "../plugin-workspace/surface/pluginSurfaceConstants";
import type { PluginSurfaceContext } from "../plugin-workspace/surface/pluginSurfaceTypes";
import { installWorkerLifecycleRelay } from "./workerLifecycleRelay";

vi.mock("../../platform/listen", () => ({ listenPluginWorkerLifecycleEvent: vi.fn() }));
vi.mock("../plugin-workspace/surface", () => ({
  listPluginSurfaces: vi.fn(() => []),
  postPluginSurfaceEvent: vi.fn(),
}));

const PLUGIN = "com.example.demo";

function surface(pluginId: string, instanceId: string): PluginSurfaceContext {
  return { pluginId, workspaceId: "main", instanceId, surfaceKind: PLUGIN_SURFACE_KIND.WORKSPACE };
}

function change(overrides: Partial<PluginWorkerLifecycleEvent> = {}): PluginWorkerLifecycleEvent {
  return {
    plugin_id: PLUGIN,
    plugin_version: "1.0.0",
    worker_id: "main",
    state: "ready",
    error_code: null,
    ...overrides,
  };
}

async function setup(surfaces: PluginSurfaceContext[]) {
  let emit: ((change: PluginWorkerLifecycleEvent) => void) | null = null;
  const unlisten = vi.fn();
  const post = vi.fn();
  const stop = installWorkerLifecycleRelay({
    listen: (handler) => {
      emit = handler;
      return Promise.resolve(unlisten);
    },
    listSurfaces: (pluginId) => surfaces.filter((item) => item.pluginId === pluginId),
    post,
  });
  await vi.waitFor(() => expect(emit).not.toBeNull());
  return { emit: (next: PluginWorkerLifecycleEvent) => emit?.(next), post, stop, unlisten };
}

describe("installWorkerLifecycleRelay", () => {
  it("posts the state to every surface of the same plugin, without plugin identity", async () => {
    const { emit, post } = await setup([
      surface(PLUGIN, "inst-1"),
      surface(PLUGIN, "inst-2"),
      surface("com.example.other", "inst-3"),
    ]);
    emit(change({ state: "failed_transient", error_code: "PLUGIN_WORKER_TIMEOUT" }));
    const payload = {
      worker_id: "main",
      state: "failed_transient",
      error_code: "PLUGIN_WORKER_TIMEOUT",
    };
    expect(post).toHaveBeenCalledTimes(2);
    expect(post).toHaveBeenCalledWith(
      "inst-1",
      PLUGIN_WORKSPACE_EVENT.WORKER_LIFECYCLE_CHANGED,
      payload,
    );
    expect(post).toHaveBeenCalledWith(
      "inst-2",
      PLUGIN_WORKSPACE_EVENT.WORKER_LIFECYCLE_CHANGED,
      payload,
    );
  });

  it("posts nothing when the plugin has no open surface", async () => {
    const { emit, post } = await setup([surface("com.example.other", "inst-3")]);
    emit(change());
    expect(post).not.toHaveBeenCalled();
  });

  it("unsubscribes on stop", async () => {
    const { stop, unlisten } = await setup([]);
    stop();
    await vi.waitFor(() => expect(unlisten).toHaveBeenCalledTimes(1));
  });
});
