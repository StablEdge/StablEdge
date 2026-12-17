// sidecar HTTP 结构化错误的观察点：`sidecarFetch` 抛出 `SidecarHttpError` 之前在这里广播一次，
// 让上层（如 api/auth 的改密门禁）按 `code` 识别，而不必在每个调用点各自 catch。
//
// 只做「注册 / 通知」：不判定业务含义、不吞原错误。platform 不反向依赖 api / stores，
// 识别逻辑由订阅方自己持有。监听器抛异常只记日志，不改变调用方拿到的原始错误。
import { logger } from "./log";

const OBSERVER_LOG_TAG = "[sidecar:error-observer]";

/** 观察器只关心的最小错误形状，避免与 `SidecarHttpError` 类形成循环引用。 */
export type ObservedSidecarError = {
  readonly status: number;
  readonly code?: string;
};

export type SidecarHttpErrorListener = (error: ObservedSidecarError) => void;

const listeners = new Set<SidecarHttpErrorListener>();

/** 注册监听器，返回取消函数；同一函数重复注册只保留一份。 */
export function onSidecarHttpError(listener: SidecarHttpErrorListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 通知全部监听器后原样返回 `error`，便于调用方写 `throw notifySidecarHttpError(err)`。 */
export function notifySidecarHttpError<E extends ObservedSidecarError>(error: E): E {
  for (const listener of [...listeners]) {
    try {
      listener(error);
    } catch (listenerError: unknown) {
      logger.warn(OBSERVER_LOG_TAG, "listener failed", listenerError);
    }
  }
  return error;
}
