/**
 * 系统通知方案（0.4.6）新增的宿主事件：渠道名单外的新会话等你批准（N5）、渠道里外部人发来的消息
 * （N6），由宿主 R5 发，前端据此提醒（`features/os-notify/channelReminders.ts`）；企业通知内容上限变化
 * （R9，`features/os-notify/notifyPolicyReader.ts`）。
 *
 * 经 `hostEventGroups.ts` 并入 `EVENT.HOST`，调用方照旧写 `EVENT.HOST.X`；事件名的值来自
 * `src/generated/ipc_constants.ts`。本文件不得 import `events.ts`（避免循环依赖）。
 */

import { HOST_EVENT } from "../generated/ipc_constants";
import type {
  ChannelInboundPayload,
  ChannelPeerPendingPayload,
  NotifyPolicy,
} from "../generated/commands";

export const OS_NOTIFY_HOST_EVENT = {
  /** 渠道名单外的新会话等你批准（`record_pending_peer`）。 */
  CHANNEL_PEER_PENDING: HOST_EVENT.CHANNEL_PEER_PENDING,
  /** 渠道里外部人发来一条消息（`handle_inbound`，进 Agent 之前）。 */
  CHANNEL_INBOUND: HOST_EVENT.CHANNEL_INBOUND,
  /** 企业通知内容上限变了（R9，全窗口广播；换账号、停同步时清成 null 也发）。 */
  NOTIFY_POLICY_CHANGED: HOST_EVENT.NOTIFY_POLICY_CHANGED,
} as const;

/** `OS_NOTIFY_HOST_EVENT.*` → payload 类型的映射，并入 `HostEventPayloadMap`。 */
export interface OsNotifyHostEventPayloadMap {
  [OS_NOTIFY_HOST_EVENT.CHANNEL_PEER_PENDING]: ChannelPeerPendingPayload;
  [OS_NOTIFY_HOST_EVENT.CHANNEL_INBOUND]: ChannelInboundPayload;
  [OS_NOTIFY_HOST_EVENT.NOTIFY_POLICY_CHANGED]: NotifyPolicy;
}
