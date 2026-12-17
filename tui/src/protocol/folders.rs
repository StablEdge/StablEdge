//! 侧栏分组（Q-257 4a，桥 1.6.0）的线上常量：字面值逐字照抄宿主 `tui_bridge/protocol_folders.rs`，
//! 两边各有一条单测钉住。能力宿主必须明确列出才算有（[`super::host_info::HostInfo::lists`]）：
//! 不报这项能力的宿主没有这些方法。宿主另有 `folders.reorder`（图形版拖动排序用），终端不排序，
//! 这里不抄；分组错误码（`docs/error-codes.md` §85）的文案宿主已按 `message_key` 给了，也不抄。

/// 方法名。
pub mod methods {
    /// `{workspace_id}` → `{workspace_id, folders, assignments}`；`folders` 已按显示顺序排好。
    pub const FOLDERS_LIST: &str = "folders.list";
    /// `{workspace_id, name, icon?, color?}` → `{folder}`。
    pub const FOLDERS_CREATE: &str = "folders.create";
    /// `{folder_id, name?, icon?, color?, pinned?}` → `{folder}`。
    pub const FOLDERS_UPDATE: &str = "folders.update";
    /// `{folder_id}` → `{deleted, id}`；组里的对话回到项目根层。
    pub const FOLDERS_DELETE: &str = "folders.delete";
    /// `{thread_id, folder_id | null}` → `{thread_id, folder_id}`；`null` 是移出分组。
    pub const CONVERSATION_MOVE: &str = "conversation.move";
}

/// 推送：某个项目的分组变了（`{workspace_id?}`，不带是全部重拉）。
pub mod events {
    pub const FOLDERS_CHANGED: &str = "folders_changed";
}

/// 能力串（`hello.host.capabilities`）。
pub mod capabilities {
    pub const MANAGE: &str = "folders.manage";
}

/// 参数与应答的字段名。
pub mod fields {
    pub const WORKSPACE_ID: &str = "workspace_id";
    pub const FOLDER_ID: &str = "folder_id";
    pub const THREAD_ID: &str = "thread_id";
    pub const NAME: &str = "name";
    pub const PINNED: &str = "pinned";
    pub const FOLDERS: &str = "folders";
    pub const ASSIGNMENTS: &str = "assignments";
    pub const FOLDER: &str = "folder";
    pub const ID: &str = "id";
}

/// 每个项目最多这么多个分组（宿主 `folders_core::constants::MAX_FOLDERS_PER_WORKSPACE`）。
pub const MAX_FOLDERS_PER_PROJECT: usize = 30;
