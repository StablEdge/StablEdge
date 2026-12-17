/**
 * StablEdge Me 本地模型核心的宿主事件，详见 docs/events.md §2.77。
 *
 * 与 `abilityEvents.ts` 同样从 `events.ts` 拆出：常量经展开并入 `EVENT.HOST`，
 * payload 映射经 `interface HostEventPayloadMap extends` 合并。团队版没有本地核心，从不发这条事件。
 *
 * 本文件不得 import `events.ts`（避免循环依赖）。
 */

import { HOST_EVENT } from "../generated/ipc_constants";
import type { CoreStatus } from "../generated/commands";

export const ME_CORE_HOST_EVENT = {
  /** 核心运行状态变了（启动中 / 就绪 / 重启中 / 停下）；载荷与 `me_core_status` 的返回同形。 */
  ME_CORE_STATUS_CHANGED: HOST_EVENT.ME_CORE_STATUS_CHANGED,
} as const;

/** `ME_CORE_HOST_EVENT.*` → payload 类型的映射，并入 `HostEventPayloadMap`。 */
export interface MeCoreHostEventPayloadMap {
  [ME_CORE_HOST_EVENT.ME_CORE_STATUS_CHANGED]: CoreStatus;
}
