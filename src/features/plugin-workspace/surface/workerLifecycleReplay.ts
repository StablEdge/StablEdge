/**
 * 界面握手补发 Worker 运行状态（插件平台 #10b 跟进）。
 *
 * `worker.lifecycle_changed` 只在状态变化时推。Worker 已被隔离、之后状态不再变化时，后打开的面板或
 * 插件窗口永远收不到。所以 `bridge.ready` 应答之后向宿主取一次本实例插件各 Worker 上次推出去的状态
 * （只含当前启用版本），只投给这一个实例。应用启动后还没推过状态的 Worker 没有事件，插件按「未启动」显示。
 *
 * 取数要走一次宿主往返，期间可能先到实时事件：已收到实时事件的 Worker 不再用补发结果覆盖。
 * 同一实例再次 `bridge.ready`（iframe 重载）时重新补发，上一轮迟到的结果丢弃。
 */
import type { PluginWorkerLifecycleState } from "../../../generated/commands";
import { PLUGIN_WORKSPACE_EVENT } from "../../../generated/pluginWorkspaceProtocol";
import { isTauriRuntime } from "../../../platform/invoke";
import { logger } from "../../../platform/log";
import { replayPluginWorkerLifecycle } from "../../../platform/pluginWorkers";

const LIFECYCLE_EVENT = PLUGIN_WORKSPACE_EVENT.WORKER_LIFECYCLE_CHANGED;

type FetchReplay = (instanceId: string) => Promise<readonly PluginWorkerLifecycleState[]>;

const liveFetch: FetchReplay = (instanceId) =>
  isTauriRuntime() ? replayPluginWorkerLifecycle(instanceId) : Promise.resolve([]);

export interface WorkerLifecycleReplay {
  /** 给实例投事件；实时的 `worker.lifecycle_changed` 也要经这里，补发才知道哪些 Worker 已有新状态。 */
  postEvent: (event: string, payload: unknown) => void;
  /** `bridge.ready` 应答发出后调用；`isLive` 在结果回来时判实例是否还在。 */
  afterBridgeReady: (isLive: () => boolean) => void;
}

function workerIdOf(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null) return null;
  const id = (payload as { worker_id?: unknown }).worker_id;
  return typeof id === "string" ? id : null;
}

/** 每个界面实例一份；`post` 是真正投进 iframe 的出口。 */
export function createWorkerLifecycleReplay(
  instanceId: string,
  post: (event: string, payload: unknown) => void,
  fetchReplay: FetchReplay = liveFetch,
): WorkerLifecycleReplay {
  let round = 0;
  let liveDuringRound: Set<string> | null = null;

  return {
    postEvent: (event, payload) => {
      if (event === LIFECYCLE_EVENT && liveDuringRound) {
        const workerId = workerIdOf(payload);
        if (workerId) liveDuringRound.add(workerId);
      }
      post(event, payload);
    },
    afterBridgeReady: (isLive) => {
      round += 1;
      const current = round;
      const seen = new Set<string>();
      liveDuringRound = seen;
      void Promise.resolve()
        .then(() => fetchReplay(instanceId))
        .then((states) => {
          if (current !== round || !isLive()) return;
          for (const state of states) {
            if (seen.has(state.worker_id)) continue;
            post(LIFECYCLE_EVENT, {
              worker_id: state.worker_id,
              state: state.state,
              error_code: state.error_code ?? null,
            });
          }
        })
        .catch((error: unknown) => {
          logger.debug("[plugin-worker-lifecycle] replay failed", { error: String(error) });
        })
        .finally(() => {
          if (current === round) liveDuringRound = null;
        });
    },
  };
}
