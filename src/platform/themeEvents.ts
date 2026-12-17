/**
 * 用户主题宿主事件（0.4.6 `.sdt` 主题包）。
 *
 * 与 `authEvents.ts` 同样从 `events.ts` 拆出控制体积：常量经展开并入 `EVENT.HOST`，
 * payload 映射经 `interface HostEventPayloadMap extends` 合并，调用方照旧写 `EVENT.HOST.X`。
 * 事件名的值仍来自 `src/generated/ipc_constants.ts`。
 *
 * 本文件不得 import `events.ts`（避免循环依赖）。
 */

import { HOST_EVENT } from "../generated/ipc_constants";
import type { ThemeChangedPayload, ThemeImportProgress } from "../generated/commands";

export const THEME_HOST_EVENT = {
  /** 当前账号的生效主题变了（应用 / 撤回 / 重置 / 删除），广播给所有窗口，各窗口重新 load。 */
  UI_THEME_CHANGED: HOST_EVENT.UI_THEME_CHANGED,
  /** 主题包导入进度；按 `requestId` 过滤，只属于发起导入的那个对话框。 */
  UI_THEME_IMPORT_PROGRESS: HOST_EVENT.UI_THEME_IMPORT_PROGRESS,
} as const;

/** `THEME_HOST_EVENT.*` → payload 类型的映射，并入 `HostEventPayloadMap`。 */
export interface ThemeHostEventPayloadMap {
  [THEME_HOST_EVENT.UI_THEME_CHANGED]: ThemeChangedPayload;
  [THEME_HOST_EVENT.UI_THEME_IMPORT_PROGRESS]: ThemeImportProgress;
}
