/**
 * 项目与对话归档域（0.4.7）错误码，由 `errorCodes.ts` 展开进 `ERROR_CODE`；调用方一律经
 * `ERROR_CODE.*` 引用。与宿主归档命令的 `codes` 对齐，登记见 `docs/error-codes.md` §62。
 */
export const ARCHIVE_ERROR = {
  /** 有对话正在运行，拒绝归档或彻底删除；`details.runningThreadIds` 列出运行中的对话。 */
  ARCHIVE_THREAD_RUNNING: "ARCHIVE_THREAD_RUNNING",
  /** 彻底删除的目标对话没有归档。 */
  THREAD_NOT_ARCHIVED: "THREAD_NOT_ARCHIVED",
  /** 项目 uuid 或对话 id 不存在（批量归档对话时不报，直接跳过）。 */
  ARCHIVE_TARGET_NOT_FOUND: "ARCHIVE_TARGET_NOT_FOUND",
} as const;
