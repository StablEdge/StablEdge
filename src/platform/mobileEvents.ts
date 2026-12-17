/**
 * 手机随行宿主事件（docs/events.md §2.31）。
 *
 * 与 `authEvents.ts` 同样从 `events.ts` 拆出控制体积：常量经展开并入 `EVENT.HOST`，
 * payload 映射经 `interface HostEventPayloadMap extends` 合并，调用方照旧写 `EVENT.HOST.X`。
 * 事件名的值仍来自 `src/generated/ipc_constants.ts`。
 *
 * 本文件不得 import `events.ts`（避免循环依赖）。
 */

import { HOST_EVENT } from "../generated/ipc_constants";
import type {
  MobileBridgeNeedsPayload,
  MobileColleagueConfirmedPayload,
  MobileInboundPayload,
  MobilePairRequestPayload,
  MobilePairResolvedPayload,
  MobileRelayStatePayload,
  MobileSecretResolvedPayload,
} from "../generated/commands";

export const MOBILE_HOST_EVENT = {
  /** 手机拿有效二维码来配对，等本机确认。 */
  MOBILE_PAIR_REQUEST: HOST_EVENT.MOBILE_PAIR_REQUEST,
  /** 配对请求已了结（允许 / 拒绝 / 超时）。 */
  MOBILE_PAIR_RESOLVED: HOST_EVENT.MOBILE_PAIR_RESOLVED,
  /** 设备增删、改名或上下线（无 payload）。 */
  MOBILE_DEVICES_CHANGED: HOST_EVENT.MOBILE_DEVICES_CHANGED,
  /** 已鉴权手机发来的业务帧。 */
  MOBILE_INBOUND: HOST_EVENT.MOBILE_INBOUND,
  /** 中转控制连接状态变化（另见 §5.3）。 */
  MOBILE_RELAY_STATE: HOST_EVENT.MOBILE_RELAY_STATE,
  /** 手机填写的密钥类卡片已由宿主写入（不含任何值），前端据此代答（手机随行配对方案 §6.22）。 */
  MOBILE_SECRET_RESOLVED: HOST_EVENT.MOBILE_SECRET_RESOLVED,
  /** 手机确认了一张同事卡，前端照桌面链路发送 / 派出后了结（同事三线接口 §6）。 */
  MOBILE_COLLEAGUE_CONFIRMED: HOST_EVENT.MOBILE_COLLEAGUE_CONFIRMED,
  /** 宿主投影推给手机的待处理项变了，主窗口据此同步手机表单（齐5）。 */
  MOBILE_BRIDGE_NEEDS: HOST_EVENT.MOBILE_BRIDGE_NEEDS,
} as const;

/** `MOBILE_HOST_EVENT.*` → payload 类型的映射，并入 `HostEventPayloadMap`。 */
export interface MobileHostEventPayloadMap {
  [MOBILE_HOST_EVENT.MOBILE_PAIR_REQUEST]: MobilePairRequestPayload;
  [MOBILE_HOST_EVENT.MOBILE_PAIR_RESOLVED]: MobilePairResolvedPayload;
  [MOBILE_HOST_EVENT.MOBILE_DEVICES_CHANGED]: null;
  [MOBILE_HOST_EVENT.MOBILE_INBOUND]: MobileInboundPayload;
  [MOBILE_HOST_EVENT.MOBILE_RELAY_STATE]: MobileRelayStatePayload;
  [MOBILE_HOST_EVENT.MOBILE_SECRET_RESOLVED]: MobileSecretResolvedPayload;
  [MOBILE_HOST_EVENT.MOBILE_COLLEAGUE_CONFIRMED]: MobileColleagueConfirmedPayload;
  [MOBILE_HOST_EVENT.MOBILE_BRIDGE_NEEDS]: MobileBridgeNeedsPayload;
}
