/**
 * `worker.progress`（0.4.5）：宿主把 Worker 进度发到主窗口，载荷里带调用方界面实例 id，
 * 这里只投给这个实例（不广播给同插件的其它界面，也不补发）。插件窗口不经这里，
 * 宿主直接按实例 id 经窗口中继投。
 *
 * 按 instanceId 而不是 pluginId 投递：工作室预览的 surface 在登记表里的键是
 * `studio-preview:<instanceId>`（与正式插件隔离），但预览调用同样值得收到自己的进度。
 * 实例归属由宿主在 `plugin_worker_invoke` 校验过，前端不再另查。
 */
import { PLUGIN_WORKSPACE_EVENT } from "../../generated/pluginWorkspaceProtocol";
import {
  listenPluginWorkerProgressEvent,
  type PluginWorkerProgressEvent,
  type UnlistenFn,
} from "../../platform/listen";
import { logger } from "../../platform/log";
import { postPluginSurfaceEvent } from "../plugin-workspace/surface";

export interface WorkerProgressRelayDeps {
  listen: (handler: (progress: PluginWorkerProgressEvent) => void) => Promise<UnlistenFn>;
  post: (instanceId: string, event: string, payload: unknown) => boolean;
}

const liveDeps: WorkerProgressRelayDeps = {
  listen: (handler) => listenPluginWorkerProgressEvent((event) => handler(event.payload)),
  post: (instanceId, event, payload) => postPluginSurfaceEvent(instanceId, event, payload),
};

/** 给插件界面的载荷：不带插件身份与实例 id（只投本实例），message 缺省为 null。 */
export function workerProgressPayload(event: PluginWorkerProgressEvent) {
  return {
    request_id: event.request_id,
    worker_id: event.worker_id,
    progress: event.progress,
    message: event.message ?? null,
  };
}

/** 宿主事件是不可信输入：关键字段形状不对就丢弃，别往 iframe 里塞。 */
export function isRoutableProgress(event: PluginWorkerProgressEvent): boolean {
  return (
    typeof event.instance_id === "string" &&
    event.instance_id.length > 0 &&
    typeof event.request_id === "string" &&
    event.request_id.length > 0 &&
    typeof event.worker_id === "string" &&
    typeof event.progress === "number" &&
    Number.isFinite(event.progress) &&
    (typeof event.message === "string" || event.message == null)
  );
}

/** 主窗口装一次；返回卸下函数。订阅失败（非 Tauri 环境）只记一条警告。 */
export function installWorkerProgressRelay(deps: WorkerProgressRelayDeps = liveDeps): () => void {
  const off = Promise.resolve()
    .then(() =>
      deps.listen((event) => {
        if (!isRoutableProgress(event)) return;
        deps.post(
          event.instance_id,
          PLUGIN_WORKSPACE_EVENT.WORKER_PROGRESS,
          workerProgressPayload(event),
        );
      }),
    )
    .catch((error: unknown) => {
      logger.warn("[plugin-worker-progress] subscribe failed", { error: String(error) });
      return null;
    });
  return () => {
    void off.then((dispose) => dispose?.());
  };
}
