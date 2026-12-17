//! 存储迁移的细分错误码（域级兜底码 `STORAGE_OP_FAILED` 仍在 `types::codes`）。
//!
//! 登记见 `docs/error-codes.md` §91.2；前端同名常量在 `src/platform/errorCodes.ts`，终端客户端按码显示文案。
//! `message` 只是给开发者看的英文定位串，界面文案一律由客户端按码查语言包。

/// 迁移种类不是 `knowledge_base` / `plugin_data`。
pub const STORAGE_MIGRATE_KIND_UNSUPPORTED: &str = "STORAGE_MIGRATE_KIND_UNSUPPORTED";
/// 目标与源目录互相嵌套（含经符号链接、目录联接解析后嵌套），复制会递归进自己。
pub const STORAGE_MIGRATE_TARGET_NESTED: &str = "STORAGE_MIGRATE_TARGET_NESTED";
/// 目标目录已存在且不是空目录：迁移只往空目录或不存在的目录里搬，失败时才能整个撤掉。
pub const STORAGE_MIGRATE_TARGET_NOT_EMPTY: &str = "STORAGE_MIGRATE_TARGET_NOT_EMPTY";
/// 复制完核对大小，目标比源小。已撤掉本次复制的内容，配置和旧目录都没动。
pub const STORAGE_MIGRATE_VERIFY_FAILED: &str = "STORAGE_MIGRATE_VERIFY_FAILED";
/// 有对话正在运行，拒绝迁移；`details.runningThreadIds` 列出这些对话（`retryable = true`）。
pub const STORAGE_MIGRATE_BUSY: &str = "STORAGE_MIGRATE_BUSY";
/// 本进程里已有一次迁移在进行（`retryable = true`）。
pub const STORAGE_MIGRATE_IN_PROGRESS: &str = "STORAGE_MIGRATE_IN_PROGRESS";
