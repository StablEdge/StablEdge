/**
 * `worker.lifecycle_changed`（插件平台 #10b）：宿主把 Worker 运行状态（已按 Worker 合并 500 ms）
 * 发到主窗口，这里转给主窗口里同插件的全部界面实例（侧栏、整页、顶栏、编辑器）。插件窗口不经这里，
 * 宿主直接经窗口中继投。
 *
 * 给插件的载荷只有 `{ worker_id, state, error_code }`：不带插件身份，`error_code` 只有错误码。
 */
import { PLUGIN_WORKSPACE_EVENT } from "../../generated/pluginWorkspaceProtocol";
import {
  listenPluginWorkerLifecycleEvent,
  type PluginWorkerLifecycleEvent,
  type UnlistenFn,
} from "../../platform/listen";
import { logger } from "../../platform/log";
import { listPluginSurfaces, postPluginSurfaceEvent } from "../plugin-workspace/surface";
import type { PluginSurfaceContext } from "../plugin-workspace/surface/pluginSurfaceTypes";

export interface WorkerLifecycleRelayDeps {
  listen: (handler: (change: PluginWorkerLifecycleEvent) => void) => Promise<UnlistenFn>;
  listSurfaces: (pluginId: string) => readonly PluginSurfaceContext[];
  post: (instanceId: string, event: string, payload: unknown) => void;
}

const liveDeps: WorkerLifecycleRelayDeps = {
  listen: (handler) => listenPluginWorkerLifecycleEvent((event) => handler(event.payload)),
  listSurfaces: (pluginId) => listPluginSurfaces(pluginId),
  post: (instanceId, event, payload) => {
    postPluginSurfaceEvent(instanceId, event, payload);
  },
};

/** 一次状态变化 → 给插件界面的载荷。 */
export function workerLifecyclePayload(change: PluginWorkerLifecycleEvent) {
  return {
    worker_id: change.worker_id,
    state: change.state,
    error_code: change.error_code ?? null,
  };
}

/** 主窗口装一次；返回卸下函数。订阅失败（非 Tauri 环境）只记一条警告。 */
export function installWorkerLifecycleRelay(deps: WorkerLifecycleRelayDeps = liveDeps): () => void {
  const off = Promise.resolve()
    .then(() =>
      deps.listen((change) => {
        const payload = workerLifecyclePayload(change);
        for (const surface of deps.listSurfaces(change.plugin_id)) {
          if (surface.pluginId !== change.plugin_id) continue;
          deps.post(surface.instanceId, PLUGIN_WORKSPACE_EVENT.WORKER_LIFECYCLE_CHANGED, payload);
        }
      }),
    )
    .catch((error: unknown) => {
      logger.warn("[plugin-worker-lifecycle] subscribe failed", { error: String(error) });
      return null;
    });
  return () => {
    void off.then((dispose) => dispose?.());
  };
}
