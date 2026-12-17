/**
 * 本地额度账本的错误码。与宿主 `src-tauri/src/governance/codes.rs` 一一对齐，登记见
 * `docs/error-codes.md`「本地额度账本」一节。
 * 没有展开进 `ERROR_CODE`：`errorCodes.ts` 已超行数上限，不再增加行数；调用方直接引用本文件。
 */
export const QUOTA_ERROR = {
  /**
   * 发流前登记本轮账本记录时，宿主退避重试用尽仍拿不到 `user.db` 写锁。账本没有写入、本轮
   * 没有发出（`retryable = true`）；发流入口自动整体重发一次，仍失败才报给用户。
   */
  QUOTA_LEDGER_BUSY: "QUOTA_LEDGER_BUSY",
} as const;

/** 错误是否是账本撞锁（按 `code` 判，不依赖 `CommandError` 类本身，便于各处测试替身）。 */
export function isQuotaLedgerBusyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === QUOTA_ERROR.QUOTA_LEDGER_BUSY
  );
}
