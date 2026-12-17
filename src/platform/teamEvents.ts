/**
 * 团队宿主事件（支3 办公室与团队）：终端桥 `team.*` 写完后宿主发 `team_changed`，图形版据此
 * 重读办公室列表与团队页，详见 docs/events.md §2.68。图形版自己的写命令不发（前端已就地更新）。
 *
 * 与 `themeEvents.ts` 同样从 `events.ts` 拆出控制体积：常量经展开并入 `EVENT.HOST`，
 * payload 映射经 `interface HostEventPayloadMap extends` 合并，调用方照旧写 `EVENT.HOST.X`。
 * 事件名的值仍来自 `src/generated/ipc_constants.ts`。
 *
 * 本文件不得 import `events.ts`（避免循环依赖）。
 */

import { HOST_EVENT } from "../generated/ipc_constants";

export const TEAM_HOST_EVENT = {
  /** 办公室、团队、角色或角色资料在终端里改了，全窗口广播。 */
  TEAM_CHANGED: HOST_EVENT.TEAM_CHANGED,
} as const;

/** `team_changed` 的 `kind`（宿主 `src-tauri/src/team_core/notify.rs::kinds`，逐字一致）。 */
export const TEAM_CHANGED_KIND = {
  OFFICE: "office",
  TEAM: "team",
  ROLE: "role",
  ROLE_MEMORY: "role_memory",
  ROLE_EXPERIENCE: "role_experience",
  ROLE_KNOWLEDGE: "role_knowledge",
} as const;

export type TeamChangedKind = (typeof TEAM_CHANGED_KIND)[keyof typeof TEAM_CHANGED_KIND];

/** 宿主用 `serde_json::json!` 拼的载荷（不经 specta）；`id` 是改动对象的 id，办公室为 thread id。 */
export interface TeamChangedPayload {
  kind: TeamChangedKind;
  id?: string;
}

/** `TEAM_HOST_EVENT.*` → payload 类型的映射，并入 `HostEventPayloadMap`。 */
export interface TeamHostEventPayloadMap {
  [TEAM_HOST_EVENT.TEAM_CHANGED]: TeamChangedPayload;
}
