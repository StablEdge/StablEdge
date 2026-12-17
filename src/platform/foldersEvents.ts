/**
 * 侧栏分组宿主事件：分组或对话归属在 user.db 里变化（任一入口：图形版、终端桥、手机随行）。
 *
 * 不并入 `events.ts` 的 `EVENT.HOST` / `HostEventPayloadMap`（那边的行数基线只降不升）：
 * 事件名登记在这里，订阅走 `listen.ts` 的 `listenFoldersChanged`。事件名的值仍来自生成的
 * `HOST_EVENT`（宿主真相源 `folders_core::constants::FOLDERS_CHANGED`）。
 *
 * 本文件不得 import `events.ts`（避免循环依赖）。
 */

import { HOST_EVENT } from "../generated/ipc_constants";

export type { FoldersChangedPayload } from "../generated/commands";

export const FOLDERS_HOST_EVENT = {
  /** 某项目的分组或对话归属变化；收到后重读该项目的分组快照，详见 docs/events.md §2.68。 */
  FOLDERS_CHANGED: HOST_EVENT.FOLDERS_CHANGED,
} as const;
