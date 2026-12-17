//! 项目、已归档对话、全局搜索与 SSH 主机（方案 C 支 9a：N3 / N4 / N5 / C9-remote）的线上常量：字面值逐字照抄
//! 宿主 `tui_bridge/protocol_projects.rs`，两边各有一条单测钉住。五项能力宿主必须明确列出才算有
//! （[`super::host_info::HostInfo::lists`]）：不报清单的老宿主没有这些方法。

/// 方法名。
pub mod methods {
    /// `{q, limit?}` → `{hits, limited}`。
    pub const THREADS_SEARCH: &str = "threads.search";
    /// `{q?, limit?}` → `{items, more}`。
    pub const THREADS_ARCHIVED_LIST: &str = "threads.archived.list";
    /// `{thread_ids, archived}` → `{changed, archived_at}`。
    pub const THREADS_ARCHIVE: &str = "threads.archive";
    /// `{thread_id, confirm?, confirm_text?}` → `{purged, id}`。
    pub const THREADS_PURGE: &str = "threads.purge";
    pub const WORKSPACES_RENAME: &str = "workspaces.rename";
    pub const WORKSPACES_PIN: &str = "workspaces.pin";
    pub const WORKSPACES_ARCHIVE: &str = "workspaces.archive";
    /// `{uuid, confirm?, confirm_text?, current_workspace_uuid?}`：目录保留。
    pub const WORKSPACES_DELETE: &str = "workspaces.delete";
    pub const WORKSPACES_ORDER: &str = "workspaces.order";
    pub const WORKSPACES_CONVERT_CANDIDATES: &str = "workspaces.convert.candidates";
    pub const WORKSPACES_CONVERT: &str = "workspaces.convert";
    pub const WORKSPACES_COMPOSITE_CREATE: &str = "workspaces.composite.create";
    pub const WORKSPACES_MEMBERS_LIST: &str = "workspaces.members.list";
    pub const WORKSPACES_MEMBERS_SET: &str = "workspaces.members.set";
    pub const WORKSPACES_RELOCATE_PREVIEW: &str = "workspaces.relocate.preview";
    pub const WORKSPACES_RELOCATE: &str = "workspaces.relocate";
    pub const WORKSPACES_REGISTER_REMOTE: &str = "workspaces.register_remote";
    pub const REMOTE_HOSTS_LIST: &str = "remote.hosts.list";
    pub const REMOTE_HOSTS_UPSERT: &str = "remote.hosts.upsert";
    pub const REMOTE_HOSTS_DELETE: &str = "remote.hosts.delete";
    pub const REMOTE_HOSTS_TEST: &str = "remote.hosts.test";
    pub const REMOTE_HOSTS_TRUST: &str = "remote.hosts.trust";
    pub const REMOTE_DIR_LIST: &str = "remote.dir.list";
}

/// 能力串（`hello.host.capabilities`）。
pub mod capabilities {
    pub const SEARCH: &str = "threads.search";
    pub const ARCHIVE: &str = "threads.archive";
    pub const MANAGE: &str = "workspaces.manage";
    pub const RELOCATE: &str = "workspaces.relocate";
    pub const REMOTE: &str = "remote.hosts";
}

/// 要分支处理的码。
pub mod codes {
    /// 没带 `confirm`：错误对象带概要（和要照抄时的 `confirm_text`），本端把说明和下一步怎么输给用户看。
    pub const CONFIRM_REQUIRED: &str = "TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED";
    pub const CONFIRM_TEXT_MISMATCH: &str = "TUI_BRIDGE_CONFIRM_TEXT_MISMATCH";
    pub const WORKSPACE_IN_USE: &str = "TUI_BRIDGE_WORKSPACE_IN_USE";
    pub const SEARCH_QUERY_EMPTY: &str = "TUI_BRIDGE_SEARCH_QUERY_EMPTY";
    /// 信任指纹时主机换了指纹：错误对象带新的 `fingerprint`。
    pub const REMOTE_FINGERPRINT_STALE: &str = "TUI_BRIDGE_REMOTE_FINGERPRINT_STALE";
    /// 服务层原码：指纹和已信任的不一致，一律不替换。
    pub const SSH_HOST_KEY_MISMATCH: &str = "SSH_HOST_KEY_MISMATCH";
}

/// 参数名。
pub mod params {
    pub const QUERY: &str = "q";
    pub const UUID: &str = "uuid";
    pub const UUIDS: &str = "uuids";
    pub const NAME: &str = "name";
    pub const PINNED: &str = "pinned";
    pub const ARCHIVED: &str = "archived";
    pub const THREAD_ID: &str = "thread_id";
    pub const THREAD_IDS: &str = "thread_ids";
    pub const CONFIRM: &str = "confirm";
    pub const CONFIRM_TEXT: &str = "confirm_text";
    pub const CURRENT_WORKSPACE_UUID: &str = "current_workspace_uuid";
    pub const INCLUDE_ARCHIVED: &str = "include_archived";
    pub const MEMBERS: &str = "members";
    pub const MEMBER_ID: &str = "id";
    pub const WORKSPACE_UUID: &str = "workspace_uuid";
    pub const ROLE: &str = "role";
    pub const PATH: &str = "path";
    pub const PLAN: &str = "plan";
    pub const RESTORE_ARCHIVED: &str = "restore_archived";
    pub const PROFILE_ID: &str = "profile_id";
    pub const REMOTE_PATH: &str = "remote_path";
    pub const ID: &str = "id";
    pub const FINGERPRINT: &str = "fingerprint";
}

/// 应答与确认卡里的字段名。
pub mod fields {
    pub const CONFIRM_TEXT: &str = "confirm_text";
    pub const HITS: &str = "hits";
    pub const LIMITED: &str = "limited";
    pub const ITEMS: &str = "items";
    pub const MORE: &str = "more";
    pub const HOSTS: &str = "hosts";
    pub const ENTRIES: &str = "entries";
    pub const CANDIDATES: &str = "candidates";
    pub const MEMBERS: &str = "members";
    pub const PLAN: &str = "plan";
    pub const FINGERPRINT: &str = "fingerprint";
    pub const KEY_TYPE: &str = "key_type";
    pub const STATUS: &str = "status";
}

/// 重定位预览的 `plan`、确认后的结果（图形版原样，字段是驼峰）。
pub mod plan {
    pub const CANONICAL_PATH: &str = "canonicalPath";
    pub const BOUND_THREADS: &str = "boundThreadCount";
    pub const ORPHAN_THREADS: &str = "orphanThreadCount";
    pub const WARNINGS: &str = "warnings";
    pub const TARGET: &str = "target";
    pub const ARCHIVED_AT: &str = "archivedAt";
    pub const THREADS_AFTER: &str = "threadCountAfter";
}

/// `remote.hosts.test` / `trust` 的 `status`。
pub mod status {
    pub const OK: &str = "ok";
    pub const UNKNOWN_HOST: &str = "unknown_host";
    pub const HOST_KEY_MISMATCH: &str = "host_key_mismatch";
    pub const TRUSTED: &str = "trusted";
}

/// 项目的 `kind`。
pub mod kinds {
    pub const SSH: &str = "ssh";
    pub const COMPOSITE: &str = "composite";
}

/// SSH 主机的 `auth_method`。
pub mod auth {
    pub const PASSWORD: &str = "password";
    pub const KEY: &str = "key";
}

/// SSH 默认端口（同图形版表单）。
pub const SSH_DEFAULT_PORT: u16 = 22;
