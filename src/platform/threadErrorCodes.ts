/**
 * thread 域细分错误码（域级兜底 `THREAD_OP_FAILED` 仍在 `errorCodes.ts`）。
 * 与宿主 `src-tauri/src/commands/storage/codes.rs` 一一对齐，登记见 `docs/error-codes.md` §35。
 * 没有展开进 `ERROR_CODE`：`errorCodes.ts` 已超行数上限，不再增加行数；调用方直接引用本文件。
 */
export const THREAD_ERROR = {
  /** 增量保存退避用尽仍拿不到 `user.db` 写锁；事务已回滚、版本没动，可保留基线重发增量。 */
  THREAD_MESSAGES_BUSY: "THREAD_MESSAGES_BUSY",
} as const;
