//! 侧栏分组（Q-257 4a）的线上常量：方法名、推送、错误码、能力串。由 `folders.rs` 用 `#[path]` 挂成
//! 子模块 `names`，不经 `protocol.rs` 再导出。
//!
//! 和 `protocol.rs` 一样，`scripts/gen-bridge-protocol-doc.mjs` 扫描 `tui_bridge/protocol*.rs`
//! 生成 `docs/桥协议.md`：常量上的 `///` 注释就是文档里的说明，错误码注释里以「处理：」开头的
//! 一行进「客户端怎么处理」一栏。
//!
//! 读写都是宿主 `folders_core`（与图形版侧栏、手机随行同一份 user.db）。分组对象
//! `{id, workspace_id, name, icon, color, pinned, position, created_at, updated_at}`；`icon`、`color`
//! 是语义键（同 `docs/手机随行配对方案.md` §6.11），不认识的键新建时用默认值、修改时忽略。

/// 方法名。
pub(super) mod methods {
    /// 一个项目的分组与归属（能力 `folders.manage`）：`{workspace_id}` → `{workspace_id, folders, assignments}`。
    /// `folders` 已按显示顺序排好（置顶在前，再按 `position`）；`assignments` 是 `[{thread_id, folder_id}]`，
    /// 只含仍在这个项目里的对话。项目不在或没有分组时两个数组都是空的。
    pub const FOLDERS_LIST: &str = "folders.list";
    /// 新建分组（写）：`{workspace_id, name, icon?, color?}` → `{folder}`，排在这个项目的最后。名字去掉首尾空白，
    /// 超过 40 个字截断；每个项目最多 30 个分组。项目不在回 `TUI_BRIDGE_NOT_FOUND`。
    pub const FOLDERS_CREATE: &str = "folders.create";
    /// 改分组（写）：`{folder_id, name?, icon?, color?, pinned?}` → `{folder}`，只改给了的字段。已是目标状态时
    /// 原样回、不推 `folders_changed`。
    pub const FOLDERS_UPDATE: &str = "folders.update";
    /// 删分组（写）：`{folder_id}` → `{deleted, id}`。组里的对话回到项目根层，对话本身不删。
    pub const FOLDERS_DELETE: &str = "folders.delete";
    /// 重排（写）：`{workspace_id, ordered_ids}` → `{ok}`。`ordered_ids` 是这个项目的分组 id，没列到的按原顺序
    /// 排在后面；置顶仍整体在前。
    pub const FOLDERS_REORDER: &str = "folders.reorder";
    /// 把对话移进分组（写）：`{thread_id, folder_id}` → `{thread_id, folder_id}`；`folder_id: null` 是移出分组。
    /// 分组要和对话在同一个项目里，不然回 `TUI_BRIDGE_NOT_FOUND`。
    pub const CONVERSATION_MOVE: &str = "conversation.move";
}

/// 推送事件名（`folder_sync.rs` 广播时用）。
pub(in crate::tui_bridge) mod events {
    /// 某个项目的分组或归属变了（图形版、手机、别的终端、本连接自己）：`{workspace_id?}`；同一项目 300 毫秒内
    /// 合并成一条，广播。不带 `workspace_id` 表示宿主丢了事件，客户端把看过的项目都重拉一遍。宿主列
    /// `folders.manage` 才推。
    pub const FOLDERS_CHANGED: &str = "folders_changed";
}

/// 分组自己的错误码（`docs/error-codes.md` §94，与图形版命令同码）；读写 user.db 失败回
/// `TUI_BRIDGE_STORAGE_FAILED`，账号切换中回 `TUI_BRIDGE_NOT_READY`。
pub(super) mod codes {
    /// 分组名去掉首尾空白后是空的。
    /// 处理：让用户重新输入名字；不要原样重试。
    pub const NAME_INVALID: &str = "FOLDER_NAME_INVALID";
    /// 这个项目已经有 30 个分组（`params.max`）。
    /// 处理：把 `message` 给用户看，先删掉或合并一些分组再建。
    pub const LIMIT_EXCEEDED: &str = "FOLDER_LIMIT_EXCEEDED";
    /// 这条对话不属于任何项目（全局对话），不能放进分组。
    /// 处理：把 `message` 给用户看；先把对话放进项目再移。
    pub const THREAD_NOT_IN_PROJECT: &str = "FOLDER_THREAD_NOT_IN_PROJECT";
    /// `folders.reorder` 的 `ordered_ids` 里有不属于这个项目的 id，或同一个 id 出现了两次。
    /// 处理：重新 `folders.list` 后按最新的分组再排。
    pub const REORDER_MISMATCH: &str = "FOLDER_REORDER_MISMATCH";
}

/// 能力串（`hello.host.capabilities`）：客户端据此显示 `/folders`，并在 `/threads` 里按分组列。
pub(super) const CAPABILITIES: [&str; 1] = ["folders.manage"];
