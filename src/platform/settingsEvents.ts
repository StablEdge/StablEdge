/**
 * Agent 偏好写后通知（方案 C 支8）：`settings_core::notify::changed` 在某一组落盘后发
 * `settings_changed`，图形版各页与 store 据此重读，详见 docs/events.md §2.69。
 *
 * 与 `teamEvents.ts` 同样从 `events.ts` 拆出控制体积，经 `hostEventGroups.ts` 并入 `EVENT.HOST`
 * 与 `HostEventPayloadMap`，调用方照旧写 `EVENT.HOST.X`。事件名的值仍来自
 * `src/generated/ipc_constants.ts`。
 *
 * 本文件不得 import `events.ts`（避免循环依赖）。
 */

import { HOST_EVENT } from "../generated/ipc_constants";

export const SETTINGS_HOST_EVENT = {
  /** Agent 偏好某一组改好了（图形版或终端发起），载荷不带值，收到自己重读。 */
  SETTINGS_CHANGED: HOST_EVENT.SETTINGS_CHANGED,
} as const;

/** `settings_changed.initiator` 的取值（宿主 `settings_core::SettingsInitiator::as_str`）。 */
export const SETTINGS_INITIATOR = {
  DESKTOP: "desktop",
  TERMINAL: "terminal",
} as const;

/** `settings_changed` payload：哪一组、哪些字段名（不带值）、谁发起的。 */
export interface SettingsChangedPayload {
  section: string;
  fields: string[];
  initiator: (typeof SETTINGS_INITIATOR)[keyof typeof SETTINGS_INITIATOR];
}

/** `SETTINGS_HOST_EVENT.*` → payload 类型的映射，并入 `HostEventPayloadMap`。 */
export interface SettingsHostEventPayloadMap {
  [SETTINGS_HOST_EVENT.SETTINGS_CHANGED]: SettingsChangedPayload;
}
