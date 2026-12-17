//! 记忆、本对话记忆、项目规则、沙箱联网（支8b）的线上常量：方法名、推送事件、能力串。
//! 分派在 `tui_bridge/memory_admin/`。`settings_changed` 事件、section 键和
//! `TUI_BRIDGE_SANDBOX_NETWORK_UNSUPPORTED`（§90）用支8a 的 `protocol_settings_write.rs`，这里不再定义。
//!
//! 和 `protocol.rs` 一样，`scripts/gen-bridge-protocol-doc.mjs` 扫描 `tui_bridge/protocol*.rs`
//! 生成 `docs/桥协议.md`：常量上的 `///` 注释就是文档里的说明，错误码注释里以「处理：」开头的
//! 一行进「客户端怎么处理」一栏。
//!
//! 删除与沙箱配置的二次确认码复用能力管理面的 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`（`protocol_manage.rs`）；
//! 记忆冲突透传服务层的 `MEMORY_REVISION_CONFLICT`，规则冲突透传 `PROJECT_RULES_CONFLICT`。

/// 方法名。
pub(super) mod methods {
    /// 长期记忆列表（能力 `memory.manage`）：`{scope?: "user"|"project", workspace_uuid?, keyword?, tag?, offset?, limit?}`
    /// （`limit` 不给或 0 用默认页长，上限 200），回 `{items: [{entry, revision}], total, tags, deepUsage}`（同图形版设置页）。
    pub const MEMORY_LIST: &str = "memory.list";
    /// 新增长期记忆（写）：`{scope, workspace_uuid?, kind: "deep"|"experience", title?, text, tags?}`；`scope = project`
    /// 时必须带 `workspace_uuid`，经验记忆不填标题时自动生成。回 `{entry, revision}`。成功后推 `settings_changed {section: "memory"}`。
    pub const MEMORY_CREATE: &str = "memory.create";
    /// 修改长期记忆（写）：`{id, workspace_uuid?, expected_revision, kind?, title?, text, tags}`（`tags` 整份替换）。
    /// 修订号不符回 `MEMORY_REVISION_CONFLICT`，条目已删回 `MEMORY_NOT_FOUND`。回 `{entry, revision}`。
    pub const MEMORY_UPDATE: &str = "memory.update";
    /// 删除长期记忆（写）：`{id, workspace_uuid?, expected_revision, confirm: true}`；没带 `confirm` 回
    /// `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`，什么都不做。回 `{deleted: true, id}`。
    pub const MEMORY_DELETE: &str = "memory.delete";
    /// 一条对话的会话级记忆（能力 `memory.manage`）：`{thread_id}`，回 `{items: [{id, scope, text, revision, created_at, updated_at}]}`（按写入先后）。
    pub const THREAD_MEMORY_LIST: &str = "thread_memory.list";
    /// 改一条会话级记忆（写）：`{thread_id, id, expected_revision, text}`，回改后的条目。修订号不符回 `MEMORY_REVISION_CONFLICT`，
    /// 超条数 / 字数上限回 `MEMORY_THREAD_BUDGET_EXCEEDED`。成功后推 `thread_memory_changed`。
    pub const THREAD_MEMORY_UPDATE: &str = "thread_memory.update";
    /// 删一条会话级记忆（写）：`{thread_id, id, expected_revision, confirm: true}`，回删掉的条目；没带 `confirm` 回
    /// `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`。成功后推 `thread_memory_changed`。
    pub const THREAD_MEMORY_DELETE: &str = "thread_memory.delete";
    /// 项目规则文件（能力 `project_rules.write`）：`{workspace_uuid}`，回 `{members: [{memberId, memberName, remote}], files: [{memberId, memberName, relativePath, scopeRoot, deprecated, editable, effective, byteCount, contentHash}], complete}`。
    pub const PROJECT_RULES_LIST: &str = "project_rules.list";
    /// 读一个规则文件：`{workspace_uuid, member_id, relative_path}`，回 `{exists, content, contentHash}`；不存在时 `exists = false`。
    pub const PROJECT_RULES_READ: &str = "project_rules.read";
    /// 保存规则文件（写）：`{workspace_uuid, member_id, relative_path, content, expected_hash}`。`content` 原样写入（不去空白）；
    /// `expected_hash` 是读取时的 `contentHash`（`sha256:` + 十六进制），新建传 `null`。文件在读取后被改过回
    /// `PROJECT_RULES_CONFLICT`（客户端重新读取再让用户改）。回新的 `{exists, content, contentHash}`。成功后推 `settings_changed {section: "project_rules"}`。
    pub const PROJECT_RULES_WRITE: &str = "project_rules.write";
    /// 沙箱联网助手状态（能力 `sandbox_network.write`）：`{}`，回 `{supported, developmentMode, installed, healthy, outdated, requiresSetup}`。
    pub const SANDBOX_NETWORK_STATUS: &str = "sandbox_network.status";
    /// 安装 / 修复 / 移除联网助手（写）：`{action: "install"|"repair"|"remove", confirm: true}`。本平台不支持回
    /// `TUI_BRIDGE_SANDBOX_NETWORK_UNSUPPORTED`；没带 `confirm` 回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`；本机桌面上会弹系统提权确认，
    /// 失败或取消回 `SANDBOX_NETWORK_SETUP_FAILED`。回新状态（同 `sandbox_network.status`）。成功后推 `settings_changed {section: "sandbox_network"}`。
    pub const SANDBOX_NETWORK_CONFIGURE: &str = "sandbox_network.configure";
}

/// 推送事件名。
pub(super) mod events {
    /// 一条对话的会话级记忆有了增删改（Agent、图形版面板、终端都算）：`{thread_id}`，广播；落后丢了事件时补一条
    /// 不带 `thread_id` 的，客户端重读开着的面板。
    pub const THREAD_MEMORY_CHANGED: &str = "thread_memory_changed";
}

/// 能力串（`hello.host.capabilities`）：客户端据此显示 `/memory`、`/rules`、`/sandbox-net`。
pub(super) const CAPABILITIES: [&str; 3] = [
    "memory.manage",
    "project_rules.write",
    "sandbox_network.write",
];
