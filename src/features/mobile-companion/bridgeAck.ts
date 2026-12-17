/** 手机随行业务桥共用的回执码与小工具（docs/手机随行配对方案.md §6.4）。 */
import type { MobileAck } from "../../api/mobile";
import { logger } from "../../platform/log";
import { CHAT_TRACE_PREFIX } from "../chat/render-window/trace";

export const ACK = {
  BAD_REQUEST: "bad_request",
  NOT_FOUND: "not_found",
  BUSY: "busy",
  REJECTED: "rejected",
  FORBIDDEN: "forbidden",
  ALREADY_RESOLVED: "need_already_resolved",
  EXPIRED: "need_expired",
  /** 这一项手机只能拒绝（桌面同一张卡也只能拒绝），却发来了允许。 */
  NOT_ALLOWED: "not_allowed",
  /** 这一类待处理项不支持该操作（如待确定项的 decline）；与宿主未知帧的 `unsupported` 同值。 */
  UNSUPPORTED: "unsupported",
  INTERNAL: "internal",
  DESKTOP_UNAVAILABLE: "desktop_unavailable",
  // 手机设置对话安全档（docs/mode/手机安全档契约.md §8），与 Rust thread_safety::code 同值
  SAFETY_DISABLED: "safety_disabled",
  KEY_REQUIRED: "key_required",
  KEY_MISMATCH: "key_mismatch",
  KEY_REJECTED: "key_rejected",
  CHALLENGE_EXPIRED: "challenge_expired",
  BAD_SIGNATURE: "bad_signature",
} as const;

/**
 * 入站帧日志：只记帧 type 与回给手机的 ack code，绝不带正文 / 设备 / 凭据。
 * 借 `[chat:trace]` 前缀让 dev 构建经 dev 日志桥落到 host.log；发布版 info 只进 console。
 */
export const INBOUND_LOG = {
  PREFIX: `${CHAT_TRACE_PREFIX} mobile.inbound`,
  TYPE_FIELD: "type",
  ACK_FIELD: "ack",
  ACK_OK: "ok",
  /** 忙时排进预发送队列的成功回执（body.queued === true）。 */
  ACK_QUEUED: "queued",
} as const;

const ackLabel = (ack: MobileAck): string => {
  if (!ack.ok) return ack.code;
  return ack.body?.queued === true ? INBOUND_LOG.ACK_QUEUED : INBOUND_LOG.ACK_OK;
};

/** 记一条入站日志后原样返回 ack，便于在回执链上内联。 */
export function logInbound(type: string, ack: MobileAck): MobileAck {
  logger.info(INBOUND_LOG.PREFIX, {
    [INBOUND_LOG.TYPE_FIELD]: type,
    [INBOUND_LOG.ACK_FIELD]: ackLabel(ack),
  });
  return ack;
}

/** 桌面对话的缺省模式（Agent Lite）。 */
export const DEFAULT_CHAT_MODE = "agent";

export type Body = Record<string, unknown>;
export const str = (value: unknown): string => (typeof value === "string" ? value : "");
export const fail = (code: string, message?: string): MobileAck => ({ ok: false, code, message });
