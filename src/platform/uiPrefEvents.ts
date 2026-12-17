/**
 * UI 偏好宿主事件（方案 C 支10b N18：纯终端改了默认终端 shell 后反向推给图形版）。
 *
 * 与 `themeEvents.ts` 同样从 `events.ts` 拆出：常量经展开并入 `EVENT.HOST`，payload 映射经
 * `interface HostEventPayloadMap extends` 合并，调用方照旧写 `EVENT.HOST.X`。事件名的值来自
 * `src/generated/ipc_constants.ts`（真相源 `src-tauri/src/ipc/constants/ui_pref_events.rs`）。
 *
 * 本文件不得 import `events.ts`（避免循环依赖）。
 */

import { HOST_EVENT } from "../generated/ipc_constants";

/** 宿主侧写了某个 UI 偏好；真相源 `commands::ui_preferences::ui_pref_changed_payload`。 */
export interface UiPrefChangedPayload {
  key: string;
  value: string;
}

export const UI_PREF_HOST_EVENT = {
  /** 宿主侧（不是本前端）改了某个 UI 偏好，广播给所有窗口；各窗口只改内存，不再写回。 */
  UI_PREF_CHANGED: HOST_EVENT.UI_PREF_CHANGED,
} as const;

/** `UI_PREF_HOST_EVENT.*` → payload 类型的映射，并入 `HostEventPayloadMap`。 */
export interface UiPrefHostEventPayloadMap {
  [UI_PREF_HOST_EVENT.UI_PREF_CHANGED]: UiPrefChangedPayload;
}
