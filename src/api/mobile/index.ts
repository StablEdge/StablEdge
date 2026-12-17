/**
 * 手机随行的宿主命令封装（docs/手机随行配对方案.md）。
 */
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { requireAccountScopeToken } from "../../platform/accountScope";
import type {
  BridgeAction,
  BridgeInput,
  JsonValue,
  MobileDevice,
  MobilePairingCode,
  MobilePushKeyStatus,
  MobilePushResult,
  MobileRelayStatePayload,
  MobileRelayUrl,
  MobileStatus,
  PushKind,
} from "../../generated/commands";

export const getMobileStatus = (): Promise<MobileStatus> => invokeCmd(CMD.MOBILE_STATUS);

/** 取一张新的配对二维码（旧码作废），必要时宿主开始监听。 */
export const startMobilePairing = (): Promise<MobilePairingCode> =>
  invokeCmd(CMD.MOBILE_PAIRING_START);

/** 收起二维码：令牌作废。 */
export const cancelMobilePairing = (): Promise<void> => invokeCmd(CMD.MOBILE_PAIRING_CANCEL);

/** 本机用户对配对请求的决定；请求已了结时返回 false。 */
export const decideMobilePair = (requestId: string, allow: boolean): Promise<boolean> =>
  invokeCmd(CMD.MOBILE_PAIR_DECIDE, { requestId, allow });

export const renameMobileDevice = (deviceId: string, name: string): Promise<MobileDevice> =>
  invokeCmd(CMD.MOBILE_DEVICE_RENAME, { deviceId, name, scopeToken: requireAccountScopeToken() });

/** 「允许此手机调整安全档」开关；关掉时宿主一并清除它的审批公钥（契约 §4.4）。 */
export const setMobileDeviceSafetyAllowed = (deviceId: string, allowed: boolean): Promise<void> =>
  invokeCmd(CMD.MOBILE_DEVICE_SAFETY_SET, {
    deviceId,
    allowed,
    scopeToken: requireAccountScopeToken(),
  });

/** 清除这台手机的审批公钥；手机下次放宽时重新登记。 */
export const clearMobileSafetyKey = (deviceId: string): Promise<void> =>
  invokeCmd(CMD.MOBILE_DEVICE_SAFETY_KEY_CLEAR, {
    deviceId,
    scopeToken: requireAccountScopeToken(),
  });

/** 对「手机登记安全档公钥」确认框的决定；请求已超时返回 false。 */
export const decideMobileSafetyKey = (requestId: string, allow: boolean): Promise<boolean> =>
  invokeCmd(CMD.MOBILE_SAFETY_KEY_DECIDE, {
    requestId,
    allow,
    scopeToken: requireAccountScopeToken(),
  });

/** 吊销：删除设备与密钥，在线连接立即断开。 */
export const revokeMobileDevice = (deviceId: string): Promise<void> =>
  invokeCmd(CMD.MOBILE_DEVICE_REVOKE, { deviceId, scopeToken: requireAccountScopeToken() });

export const setMobileEnabled = (enabled: boolean): Promise<MobileStatus> =>
  invokeCmd(CMD.MOBILE_SET_ENABLED, { enabled, scopeToken: requireAccountScopeToken() });

/** 设置页「手机连接（Beta）」：宿主持久化，关掉立即停止监听并断开手机。 */
export const setMobileBetaEnabled = (enabled: boolean): Promise<MobileStatus> =>
  invokeCmd(CMD.MOBILE_BETA_SET, { enabled, scopeToken: requireAccountScopeToken() });

/** 推一帧给手机；`deviceId` 为空表示所有在线设备。返回送达份数。 */
export const pushToMobile = (
  deviceId: string | null,
  kind: string,
  body: unknown,
): Promise<number> => invokeCmd(CMD.MOBILE_PUSH, { deviceId, kind, body: body as JsonValue });

/**
 * 宿主投影（齐5）：把投影输入与这段时间的手机动作交给宿主，宿主算帧并推给手机。
 * `seq` 单调递增，旧的、重复的被丢掉（返回 false）；动作处理完才返回。
 */
export const sendBridgeInput = (
  seq: number,
  input: BridgeInput,
  actions: BridgeAction[],
): Promise<boolean> => invokeCmd(CMD.MOBILE_BRIDGE_INPUT, { seq, input, actions });

// ── 推送（桌面直连 APNs，§6.8） ─────────────────────────────

export const getMobilePushKeyStatus = (): Promise<MobilePushKeyStatus> =>
  invokeCmd(CMD.MOBILE_PUSH_KEY_STATUS);

/** 导入 Apple Developer 下载的 .p8；宿主校验后存进钥匙串。 */
export const importMobilePushKey = (
  path: string,
  keyId: string,
  teamId: string,
): Promise<MobilePushKeyStatus> =>
  invokeCmd(CMD.MOBILE_PUSH_KEY_IMPORT, {
    path,
    keyId,
    teamId,
    scopeToken: requireAccountScopeToken(),
  });

export const removeMobilePushKey = (): Promise<MobilePushKeyStatus> =>
  invokeCmd(CMD.MOBILE_PUSH_KEY_REMOVE, { scopeToken: requireAccountScopeToken() });

/** 给所有登记过推送的手机发一条测试通知，返回逐台结果。 */
export const testMobilePush = (title: string, body: string): Promise<MobilePushResult[]> =>
  invokeCmd(CMD.MOBILE_PUSH_TEST, { title, body });

/**
 * 只发给当前没连着的手机；宿主按设备选路（中转句柄 / 直连 APNs）。返回发出份数。
 * `needId` 只在审批 / 提问时传，进密文，点通知直达。
 */
export const notifyMobile = (
  conversationId: string | null,
  title: string,
  body: string,
  kind: PushKind,
  needId: string | null = null,
): Promise<number> => invokeCmd(CMD.MOBILE_NOTIFY, { conversationId, title, body, kind, needId });

// ── 中转（relay-service.md） ─────────────────────────────

export const getMobileRelayUrl = (): Promise<MobileRelayUrl> => invokeCmd(CMD.MOBILE_RELAY_URL_GET);

/** 只收 https 基础地址；`null` 或空串恢复默认。换地址时宿主先作废旧 rv 再重新注册。 */
export const setMobileRelayUrl = (url: string | null): Promise<MobileRelayUrl> =>
  invokeCmd(CMD.MOBILE_RELAY_URL_SET, { url, scopeToken: requireAccountScopeToken() });

/** 中转单独开关：关闭只断开连接（不作废 rv，重新打开手机不用重新配对），状态经 `mobile_relay_state` 推送。 */
export const setMobileRelayEnabled = (enabled: boolean): Promise<MobileRelayUrl> =>
  invokeCmd(CMD.MOBILE_RELAY_SET_ENABLED, { enabled, scopeToken: requireAccountScopeToken() });

/** 中转状态快照；变化经 `mobile_relay_state` 事件推送。 */
export const getMobileRelayState = (): Promise<MobileRelayStatePayload> =>
  invokeCmd(CMD.MOBILE_RELAY_STATE_GET);

export type MobileAck =
  | { ok: true; body?: Record<string, unknown> }
  | { ok: false; code: string; message?: string; body?: Record<string, unknown> };

export const ackMobile = (deviceId: string, frameId: string, ack: MobileAck): Promise<boolean> =>
  invokeCmd(CMD.MOBILE_ACK, {
    deviceId,
    frameId,
    ok: ack.ok,
    code: ack.ok ? null : ack.code,
    message: ack.ok ? null : (ack.message ?? null),
    body: (ack.body ?? null) as JsonValue | null,
  });
