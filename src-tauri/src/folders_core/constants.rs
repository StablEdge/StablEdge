//! 侧栏分组的上限、默认值与键表。前端 `sidebarFolderStore.ts` / `sidebarFolderAppearance.tsx`
//! 用同一组值，`tests.rs` 里有用例对拍两边的键表，改一边另一边要跟着改。

/// 每个项目最多这么多个分组（与前端 `MAX_SIDEBAR_FOLDERS_PER_WORKSPACE` 一致）。
pub const MAX_FOLDERS_PER_WORKSPACE: usize = 30;
/// 分组名最多这么多个字符（按 Unicode 标量计），超出截断（与前端 `SIDEBAR_FOLDER_NAME_MAX_LENGTH` 一致）。
pub const MAX_FOLDER_NAME_CHARS: usize = 40;
/// 新分组 id 的前缀，后接 UUID v4（与前端旧数据同一格式，导入时 id 原样保留）。
pub const FOLDER_ID_PREFIX: &str = "folder-";
/// 图标不在键表里时用的默认值。
pub const DEFAULT_FOLDER_ICON: &str = "folder";
/// 颜色不在键表里时用的默认值。
pub const DEFAULT_FOLDER_COLOR: &str = "neutral";

/// 图标语义键（docs/手机随行配对方案.md §6.11）。
pub const FOLDER_ICON_KEYS: &[&str] = &[
    "folder",
    "briefcase",
    "bug",
    "rocket",
    "flask",
    "book",
    "terminal",
    "database",
    "server",
    "users",
    "palette",
    "zap",
    "star",
    "code",
    "globe",
    "shield",
    "layers",
    "wrench",
];

/// 颜色语义键（同上）。
pub const FOLDER_COLOR_KEYS: &[&str] =
    &["neutral", "brand", "info", "success", "warning", "danger"];

/// 宿主事件：某个项目的分组或对话归组有实际改动时广播到所有窗口（docs/events.md §2.70）；
/// 终端桥转成同名推送（300ms 去抖）。payload: [`super::types::FoldersChangedPayload`]。
pub const FOLDERS_CHANGED: &str = "folders_changed";
/// codegen 枚举源：`codegen_ipc::host_events` 把它并进宿主事件全集，生成 `HOST_EVENT.FOLDERS_CHANGED`。
pub const HOST_EVENTS: &[(&str, &str)] = &[("FOLDERS_CHANGED", FOLDERS_CHANGED)];

/// `runtime_state` 里「旧 localStorage 分组已导入过」的标记键；user.db 本身按账号分，标记也就按账号。
pub const RUNTIME_KEY_FOLDERS_IMPORTED: &str = "sidebar_folders_imported";
/// 标记的值（只看有没有，不看内容）。
pub(super) const IMPORTED_MARK: &str = "1";

/// 全局对话（不属于任何项目）的 `thread.workspace_uuid` 归一化后的值。
pub(super) const GLOBAL_WORKSPACE: &str = "";

pub(super) const LOG_TARGET: &str = "stabledge::folders";
/// `AppState` 还没就绪（启动早期）时的错误文案。
pub(super) const HOST_STATE_NOT_READY: &str = "host state is not ready";
