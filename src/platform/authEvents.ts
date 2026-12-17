/**
 * 登录会话宿主事件（内测问题 0077 起）。
 *
 * 与 `threadEvents.ts` 同样从 `events.ts` 拆出控制体积：常量经展开并入 `EVENT.HOST`，
 * payload 映射经 `interface HostEventPayloadMap extends` 合并，调用方照旧写 `EVENT.HOST.X`。
 * 事件名的值仍来自 `src/generated/ipc_constants.ts`。
 *
 * 本文件不得 import `events.ts`（避免循环依赖）。
 */

import { HOST_EVENT } from "../generated/ipc_constants";
import type {
  AuthPasswordChangePayload,
  AuthSessionInvalidatedPayload,
} from "../generated/commands";

export const AUTH_HOST_EVENT = {
  /** 宿主得知登录会话已被服务端判死（如他处改密），详见 `docs/events.md` §2.52。 */
  AUTH_SESSION_INVALIDATED: HOST_EVENT.AUTH_SESSION_INVALIDATED,
  /** 宿主「需要改密」标志 false → true（Q-91），详见 `docs/events.md` §2.55。不是会话失效。 */
  AUTH_PASSWORD_CHANGE_REQUIRED: HOST_EVENT.AUTH_PASSWORD_CHANGE_REQUIRED,
  /** 宿主「需要改密」标志 true → false（只由 UB 权威响应清除）。 */
  AUTH_PASSWORD_CHANGE_CLEARED: HOST_EVENT.AUTH_PASSWORD_CHANGE_CLEARED,
} as const;

/** `AUTH_HOST_EVENT.*` → payload 类型的映射，并入 `HostEventPayloadMap`。 */
export interface AuthHostEventPayloadMap {
  [AUTH_HOST_EVENT.AUTH_SESSION_INVALIDATED]: AuthSessionInvalidatedPayload;
  [AUTH_HOST_EVENT.AUTH_PASSWORD_CHANGE_REQUIRED]: AuthPasswordChangePayload;
  [AUTH_HOST_EVENT.AUTH_PASSWORD_CHANGE_CLEARED]: AuthPasswordChangePayload;
}
