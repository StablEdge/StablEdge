import { ERROR_CODE } from "../../../platform/errorCodes";

/** 条目状态，与宿主 `thread_outbox.status` 一致。 */
export const OUTBOX_STATUS = {
  PENDING: "pending",
  FAILED: "failed",
} as const;

export type OutboxStatus = (typeof OUTBOX_STATUS)[keyof typeof OUTBOX_STATUS];

/**
 * 前端自记的原因码：重启后发现上次没等到送达确认（宿主没有对应的码）。
 * 只写进 `last_error_code`，不是宿主错误码。
 */
export const OUTBOX_INTERRUPTED_CODE = "OUTBOX_INTERRUPTED";

/** 失败原因码 → 文案键；不在表里的都按 `unknown`。 */
const REASON_KEY_BY_CODE: Readonly<Record<string, string>> = {
  [ERROR_CODE.AGENT_THREAD_STREAM_ACTIVE]: "outbox.reason.busy",
  [ERROR_CODE.AGENT_OP_FAILED]: "outbox.reason.offline",
  [ERROR_CODE.SIDECAR_OP_FAILED]: "outbox.reason.offline",
  [OUTBOX_INTERRUPTED_CODE]: "outbox.reason.interrupted",
};

const UNKNOWN_REASON_KEY = "outbox.reason.unknown";

export function outboxReasonKey(code: string | undefined): string {
  return (code && REASON_KEY_BY_CODE[code]) || UNKNOWN_REASON_KEY;
}
