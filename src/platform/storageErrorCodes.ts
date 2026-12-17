/**
 * 存储迁移与版本说明域（支9b）错误码，由 `errorCodes.ts` 展开进 `ERROR_CODE`；调用方一律经
 * `ERROR_CODE.*` 引用。与宿主 `commands::storage::admin_core::codes`、
 * `commands::changelog_core::codes` 对齐，登记见 `docs/error-codes.md` §91.2。
 */
export const STORAGE_ERROR = {
  /** 迁移种类不是 `knowledge_base` / `plugin_data`。 */
  STORAGE_MIGRATE_KIND_UNSUPPORTED: "STORAGE_MIGRATE_KIND_UNSUPPORTED",
  /** 目标与源目录互相嵌套（含经符号链接、目录联接解析后嵌套）。 */
  STORAGE_MIGRATE_TARGET_NESTED: "STORAGE_MIGRATE_TARGET_NESTED",
  /** 目标目录已存在且不是空目录。 */
  STORAGE_MIGRATE_TARGET_NOT_EMPTY: "STORAGE_MIGRATE_TARGET_NOT_EMPTY",
  /** 复制完核对大小没通过；本次复制的内容已撤掉，配置和旧目录都没动。 */
  STORAGE_MIGRATE_VERIFY_FAILED: "STORAGE_MIGRATE_VERIFY_FAILED",
  /** 有对话正在运行，拒绝迁移；`details.runningThreadIds` 列出这些对话（`retryable = true`）。 */
  STORAGE_MIGRATE_BUSY: "STORAGE_MIGRATE_BUSY",
  /** 本进程里已有一次迁移在进行（`retryable = true`）。 */
  STORAGE_MIGRATE_IN_PROGRESS: "STORAGE_MIGRATE_IN_PROGRESS",
  /** 打包随附的更新说明目录解析不出来或读不了。 */
  CHANGELOG_READ_FAILED: "CHANGELOG_READ_FAILED",
} as const;
