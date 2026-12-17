//! 记忆、本对话记忆、项目规则、沙箱联网（支8b）的线上常量：字面值逐字照抄宿主
//! `tui_bridge/protocol_memory.rs`，两边各有一条单测钉住。三项能力宿主必须明确列出才算有
//! （[`super::host_info::HostInfo::lists`]）：不报清单的老宿主没有这些方法。

/// 方法名。
pub mod methods {
    /// `{scope?, workspace_uuid?, keyword?, tag?, offset?, limit?}` → `{items: [{entry, revision}], total, tags, deepUsage}`。
    pub const MEMORY_LIST: &str = "memory.list";
    /// `{scope, workspace_uuid?, kind, title?, text, tags?}` → `{entry, revision}`。
    pub const MEMORY_CREATE: &str = "memory.create";
    /// `{id, workspace_uuid?, expected_revision, kind?, title?, text, tags}` → `{entry, revision}`。
    pub const MEMORY_UPDATE: &str = "memory.update";
    /// `{id, workspace_uuid?, expected_revision, confirm: true}` → `{deleted, id}`。
    pub const MEMORY_DELETE: &str = "memory.delete";
    /// `{thread_id}` → `{items}`。
    pub const THREAD_MEMORY_LIST: &str = "thread_memory.list";
    /// `{thread_id, id, expected_revision, text}` → 条目。
    pub const THREAD_MEMORY_UPDATE: &str = "thread_memory.update";
    /// `{thread_id, id, expected_revision, confirm: true}` → 删掉的条目。
    pub const THREAD_MEMORY_DELETE: &str = "thread_memory.delete";
    /// `{workspace_uuid}` → `{members, files, complete}`。
    pub const PROJECT_RULES_LIST: &str = "project_rules.list";
    /// `{workspace_uuid, member_id, relative_path}` → `{exists, content, contentHash}`。
    pub const PROJECT_RULES_READ: &str = "project_rules.read";
    /// `{workspace_uuid, member_id, relative_path, content, expected_hash}`（新建 `null`）→ 同 read。
    pub const PROJECT_RULES_WRITE: &str = "project_rules.write";
    /// `{}` → `{supported, developmentMode, installed, healthy, outdated, requiresSetup}`。
    pub const SANDBOX_NETWORK_STATUS: &str = "sandbox_network.status";
    /// `{action, confirm: true}` → 新状态。
    pub const SANDBOX_NETWORK_CONFIGURE: &str = "sandbox_network.configure";
}

/// 推送事件名。
pub mod events {
    /// `{thread_id?}`：会话级记忆变了（不带 `thread_id` 是落后补发，开着的面板都重读）。
    pub const THREAD_MEMORY_CHANGED: &str = "thread_memory_changed";
    /// `{section, fields, initiator}`：设置类数据变了，开着对应面板的重读（支8a 的事件，转引不另记）。
    pub use crate::protocol::settings_write::events::SETTINGS_CHANGED;
}

/// `settings_changed.section` 里本族的三个取值。
pub mod sections {
    pub const MEMORY: &str = "memory";
    pub const PROJECT_RULES: &str = "project_rules";
    pub const SANDBOX_NETWORK: &str = "sandbox_network";
}

/// 能力串（`hello.host.capabilities`）。
pub mod capabilities {
    pub const MEMORY: &str = "memory.manage";
    pub const PROJECT_RULES: &str = "project_rules.write";
    pub const SANDBOX_NETWORK: &str = "sandbox_network.write";
}

/// 用到的错误码。
pub mod codes {
    /// 记忆在别处刚改过（服务层原码）：重读后让用户再改。
    pub const MEMORY_REVISION_CONFLICT: &str = "MEMORY_REVISION_CONFLICT";
    /// 规则文件在打开后被改过（服务层原码）：提示重新打开。
    pub const PROJECT_RULES_CONFLICT: &str = "PROJECT_RULES_CONFLICT";
    /// 本平台没有沙箱联网助手。
    pub const SANDBOX_NETWORK_UNSUPPORTED: &str = "TUI_BRIDGE_SANDBOX_NETWORK_UNSUPPORTED";
}

/// 参数与应答里的字段名。
pub mod fields {
    pub const ENTRY: &str = "entry";
    pub const REVISION: &str = "revision";
    pub const TOTAL: &str = "total";
    pub const ID: &str = "id";
    pub const TEXT: &str = "text";
    pub const KIND: &str = "kind";
    pub const SCOPE: &str = "scope";
    pub const TAGS: &str = "tags";
    pub const KEYWORD: &str = "keyword";
    pub const LIMIT: &str = "limit";
    pub const WORKSPACE_UUID: &str = "workspace_uuid";
    pub const THREAD_ID: &str = "thread_id";
    pub const EXPECTED_REVISION: &str = "expected_revision";
    pub const CONFIRM: &str = "confirm";
    pub const SECTION: &str = "section";
    /// 规则：参数是 snake_case，应答是 camelCase。
    pub const MEMBER_ID: &str = "member_id";
    pub const RELATIVE_PATH: &str = "relative_path";
    pub const CONTENT: &str = "content";
    pub const EXPECTED_HASH: &str = "expected_hash";
    pub const FILES: &str = "files";
    pub const COMPLETE: &str = "complete";
    pub const REPLY_MEMBER_ID: &str = "memberId";
    pub const REPLY_MEMBER_NAME: &str = "memberName";
    pub const REPLY_RELATIVE_PATH: &str = "relativePath";
    pub const REPLY_CONTENT_HASH: &str = "contentHash";
    pub const EXISTS: &str = "exists";
    pub const EDITABLE: &str = "editable";
    pub const EFFECTIVE: &str = "effective";
    pub const DEPRECATED: &str = "deprecated";
    pub const MEMBERS: &str = "members";
    pub const REMOTE: &str = "remote";
    /// 沙箱联网状态。
    pub const ACTION: &str = "action";
    pub const SUPPORTED: &str = "supported";
    pub const DEVELOPMENT_MODE: &str = "developmentMode";
    pub const INSTALLED: &str = "installed";
    pub const HEALTHY: &str = "healthy";
    pub const OUTDATED: &str = "outdated";
}

/// 记忆的取值（服务层 snake_case）。
pub mod values {
    pub const SCOPE_USER: &str = "user";
    pub const SCOPE_PROJECT: &str = "project";
    pub const KIND_DEEP: &str = "deep";
    pub const KIND_EXPERIENCE: &str = "experience";
    pub const ACTION_INSTALL: &str = "install";
    pub const ACTION_REPAIR: &str = "repair";
    pub const ACTION_REMOVE: &str = "remove";
    /// 新建规则文件的默认相对路径。
    pub const DEFAULT_RULE_FILE: &str = "AGENTS.md";
}
