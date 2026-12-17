/**
 * 对话级宿主事件：对话安全档（含手机登记安全档签名公钥）、对话访问范围、主从对话关联、流槽空闲、
 * 对话定时，以及项目与对话归档、项目重定位（0.4.7）。
 *
 * 与 `threadLinkCommands.ts` 同样从 `events.ts` 拆出控制体积：常量经展开并入 `EVENT.HOST`，
 * payload 映射经 `interface HostEventPayloadMap extends` 合并，调用方照旧写 `EVENT.HOST.X`。
 * 事件名的值仍来自 `src/generated/ipc_constants.ts`。
 *
 * 本文件不得 import `events.ts`（避免循环依赖）。
 */

import { HOST_EVENT } from "../generated/ipc_constants";
import type {
  MobileSafetyKeyRequestPayload,
  MobileSafetyKeyResolvedPayload,
  ThreadAccessScopeChangedPayload,
  ThreadArchiveChangedPayload,
  ThreadIdlePayload,
  ThreadLinkChangedPayload,
  ThreadSafetyChangedPayload,
  ThreadScheduleChangedPayload,
  ThreadScheduleRunChangedPayload,
  WorkspaceArchiveChangedPayload,
  WorkspaceRelocatedPayload,
} from "../generated/commands";

export const THREAD_HOST_EVENT = {
  /** 手机随行：已配对手机第一次出示安全档签名公钥，等本机确认，详见手机随行配对方案 §6.20。 */
  MOBILE_SAFETY_KEY_REQUEST: HOST_EVENT.MOBILE_SAFETY_KEY_REQUEST,
  /** 手机随行：安全档公钥登记已了结，详见手机随行配对方案 §6.20。 */
  MOBILE_SAFETY_KEY_RESOLVED: HOST_EVENT.MOBILE_SAFETY_KEY_RESOLVED,
  /** 对话安全档宿主状态变化（revision +1），详见手机安全档契约 §3.6、§7.3。 */
  THREAD_SAFETY_CHANGED: HOST_EVENT.THREAD_SAFETY_CHANGED,
  /** 对话单独设的文件访问范围变化（revision +1），详见 docs/events.md §2.61。 */
  THREAD_ACCESS_SCOPE_CHANGED: HOST_EVENT.THREAD_ACCESS_SCOPE_CHANGED,
  /** 主从对话归属（左栏分组）变化。 */
  THREAD_LINK_CHANGED: HOST_EVENT.THREAD_LINK_CHANGED,
  /** 宿主已注销该对话的流槽（收尾写库之后），被「已有活动流」拒绝的发送方据此立即重投，详见 docs/events.md §2.49。 */
  AGENT_THREAD_IDLE: HOST_EVENT.AGENT_THREAD_IDLE,
  /** 对话定时项增删改（created / cancelled / completed / paused / resumed / updated / deleted），docs/events.md §2.53。 */
  THREAD_SCHEDULE_CHANGED: HOST_EVENT.THREAD_SCHEDULE_CHANGED,
  /** 对话定时运行记录变化；`status = queued` 兼作投递唤醒信号，docs/events.md §2.54。 */
  THREAD_SCHEDULE_RUN_CHANGED: HOST_EVENT.THREAD_SCHEDULE_RUN_CHANGED,
  /** 项目归档状态变化（`archived_at` 为 null 即已恢复）；全窗口广播，见 docs/events.md「归档」。 */
  WORKSPACE_ARCHIVE_CHANGED: HOST_EVENT.WORKSPACE_ARCHIVE_CHANGED,
  /** 对话归档 / 恢复 / 彻底删除（`kind` = archived / restored / purged）；全窗口广播。 */
  THREAD_ARCHIVE_CHANGED: HOST_EVENT.THREAD_ARCHIVE_CHANGED,
  /** 项目根重定位完成（两个入口的 move 确认后）；全窗口广播，见 docs/events.md「项目重定位」。 */
  WORKSPACE_RELOCATED: HOST_EVENT.WORKSPACE_RELOCATED,
} as const;

/** `THREAD_HOST_EVENT.*` → payload 类型的映射，并入 `HostEventPayloadMap`。 */
export interface ThreadHostEventPayloadMap {
  [THREAD_HOST_EVENT.MOBILE_SAFETY_KEY_REQUEST]: MobileSafetyKeyRequestPayload;
  [THREAD_HOST_EVENT.MOBILE_SAFETY_KEY_RESOLVED]: MobileSafetyKeyResolvedPayload;
  [THREAD_HOST_EVENT.THREAD_SAFETY_CHANGED]: ThreadSafetyChangedPayload;
  [THREAD_HOST_EVENT.THREAD_ACCESS_SCOPE_CHANGED]: ThreadAccessScopeChangedPayload;
  [THREAD_HOST_EVENT.THREAD_LINK_CHANGED]: ThreadLinkChangedPayload;
  [THREAD_HOST_EVENT.AGENT_THREAD_IDLE]: ThreadIdlePayload;
  [THREAD_HOST_EVENT.THREAD_SCHEDULE_CHANGED]: ThreadScheduleChangedPayload;
  [THREAD_HOST_EVENT.THREAD_SCHEDULE_RUN_CHANGED]: ThreadScheduleRunChangedPayload;
  [THREAD_HOST_EVENT.WORKSPACE_ARCHIVE_CHANGED]: WorkspaceArchiveChangedPayload;
  [THREAD_HOST_EVENT.THREAD_ARCHIVE_CHANGED]: ThreadArchiveChangedPayload;
  [THREAD_HOST_EVENT.WORKSPACE_RELOCATED]: WorkspaceRelocatedPayload;
}
