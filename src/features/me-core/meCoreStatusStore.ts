/**
 * 本地模型核心的运行状态镜像：启动时读一次 `me_core_status`，之后跟 `me_core_status_changed`（events.md §2.77）。
 * 核心变成 `ready` 时刷新模型目录（核心刚拉起、或用户改了配置后重启，目录可能变了）。
 */
import { create } from "zustand";
import type { CoreStatus } from "../../generated/commands";
import { EVENT } from "../../platform/events";
import { listenHostEvent } from "../../platform/listen";
import { logger } from "../../platform/log";
import { useModelStore } from "../../stores/modelStore";
import { meCoreStatus } from "./meCoreApi";

export const ME_CORE_STATE = {
  UNAVAILABLE: "unavailable",
  NOT_STARTED: "not_started",
  STARTING: "starting",
  READY: "ready",
  RESTARTING: "restarting",
  FAILED: "failed",
} as const;

interface MeCoreStatusState {
  status: CoreStatus | null;
  setStatus: (status: CoreStatus) => void;
}

export const useMeCoreStatusStore = create<MeCoreStatusState>((set) => ({
  status: null,
  setStatus: (status) => set({ status }),
}));

export function coreState(status: CoreStatus | null): CoreStatus["state"] | null {
  return status?.state ?? null;
}

/** `failed` 时的码与说明；其它状态为 null。 */
export function coreFailure(status: CoreStatus | null): { code: string; message: string } | null {
  return status?.state === ME_CORE_STATE.FAILED
    ? { code: status.code, message: status.message }
    : null;
}

function apply(status: CoreStatus): void {
  const previous = coreState(useMeCoreStatusStore.getState().status);
  useMeCoreStatusStore.getState().setStatus(status);
  if (coreState(status) === ME_CORE_STATE.READY && previous !== ME_CORE_STATE.READY) {
    void useModelStore.getState().loadModels();
  }
}

/** 装上状态同步，返回卸载函数（外壳按账号重装）。 */
export function installMeCoreStatusSync(): () => void {
  let disposed = false;
  const unlisten = listenHostEvent(EVENT.HOST.ME_CORE_STATUS_CHANGED, (event) => {
    if (!disposed) apply(event.payload);
  });
  meCoreStatus().then(
    (status) => {
      if (!disposed) apply(status);
    },
    (error: unknown) => logger.warn("[me-core] status read failed", error),
  );
  return () => {
    disposed = true;
    void unlisten.then((fn) => fn());
  };
}
