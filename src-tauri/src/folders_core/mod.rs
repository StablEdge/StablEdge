//! 对话侧栏分组（Q-257 4a）：分组定义与对话归属存在 user.db 的 `sidebar_folder` / `thread_folder`
//! 两张表（表结构与开库建表见 `storage::db::sidebar_folder_schema`），读写全在这里。
//!
//! 三个入口调同一套 [`ops`]：图形版命令（`commands/folders.rs`，gui 薄入口）、终端桥
//! （`tui_bridge/folders.rs`）、手机随行（`mobile/business/organize.rs`，两种模式都由宿主处理）。
//! 不受 gui 门控，纯终端宿主照样可用；不持有 `AppHandle`，事件经 [`crate::host::HostContext`] 发。
//!
//! 规则：
//! - 显示顺序：置顶在前，同一档按 `position`（项目内的数组下标，新建排最后，拖动重排改它）。
//! - 名字 trim 后为空报错，超过 40 个字符截断；图标、颜色不在键表里用默认值（新建）或忽略（修改）。
//! - 每个项目最多 30 个分组；全局对话不能放进分组。
//! - 不加外键：删对话、删项目时调用方在自己的删除事务里调 [`purge_thread`] / [`purge_workspace`]；
//!   其余残留归属在每次写入时顺手清，读的时候也排除。
//! - 每次有实际改动的写入后广播 `folders_changed{workspace_id}`（[`notify_changed`]）。

pub mod codes;
pub mod constants;
mod import;
pub mod normalize;
mod notify;
mod ops;
mod purge;
mod store;
mod store_move;
pub mod types;

pub(crate) use notify::notify_changed;
pub use ops::{
    create, delete, import, list, list_all, move_thread, reorder, thread_project, update,
};
pub(crate) use purge::{purge_thread, purge_workspace};
/// 只给 codegen 登记类型用。
#[cfg(feature = "codegen")]
pub use types::FoldersChangedPayload;
pub use types::{
    FolderCreate, FolderError, FolderImportEntry, FolderImportResult, FolderPatch, FolderSnapshot,
    Missing, SidebarFolder,
};

#[cfg(test)]
mod tests;

#[cfg(test)]
mod host_tests;

#[cfg(test)]
mod import_tests;
