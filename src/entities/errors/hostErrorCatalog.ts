/**
 * 前端视为「已知」的 Host 错误码（Tauri command 的 `SerializableError.code`）。
 *
 * DAB 目录（`dabErrorPolicy.ts`）只覆盖后端错误码；Host 自己的码不在其中，`decideDabError`
 * 会把它们判成 `known=false`。这里登记的码前端有专门的处理与文案（如撞流的
 * `threadStreamActive`、额度账本撞锁的 `quotaLedgerBusy`），错误通知与诊断报告里应标为已知。
 * 码值以 `src/platform/errorCodes.ts` 及分域的 `src/platform/*ErrorCodes.ts` 为真源，不在此处写裸字符串。
 */
import { ERROR_CODE } from "../../platform/errorCodes";
import { QUOTA_ERROR } from "../../platform/quotaErrorCodes";

export const HOST_KNOWN_ERROR_CODES: ReadonlySet<string> = new Set<string>([
  ERROR_CODE.AGENT_THREAD_STREAM_ACTIVE,
  QUOTA_ERROR.QUOTA_LEDGER_BUSY,
]);

/** `code` 是否为前端已知的 Host 错误码。 */
export function isHostKnownErrorCode(code: string | null | undefined): boolean {
  return typeof code === "string" && HOST_KNOWN_ERROR_CODES.has(code);
}
