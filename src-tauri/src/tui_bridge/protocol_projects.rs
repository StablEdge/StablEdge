//! 项目、已归档对话、全局搜索与 SSH 主机（方案 C 支 9a：N3 / N4 / N5 / C9-remote）的线上常量：方法名、
//! 桥自己的错误码（`docs/error-codes.md` §91）、能力串。由 `projects.rs` 用 `#[path]` 挂成子模块 `names`，
//! 不经 `protocol.rs` 再导出。
//!
//! 和 `protocol.rs` 一样，`scripts/gen-bridge-protocol-doc.mjs` 扫描 `tui_bridge/protocol*.rs`
//! 生成 `docs/桥协议.md`：常量上的 `///` 注释就是文档里的说明，错误码注释里以「处理：」开头的
//! 一行进「客户端怎么处理」一栏。
//!
//! 两步确认（不带 `confirm` 先回确认卡）复用能力管理面的 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`；彻底删除和删项目
//! 另要 `confirm_text`（照抄确认卡里的 `confirm_text`）。写操作成功后推 `manage_changed`：项目类 `kind` 为
//! `workspaces`，已归档对话类为 `archived_threads`；涉及的对话另推 `threads_changed`。服务层的错误码原样透传
//! （`WORKSPACE_*`、`ARCHIVE_*`、`THREAD_NOT_ARCHIVED`、`SSH_*`、`SFTP_*`），错误对象带服务层的 `details`。

/// 方法名（敏感方法表 `protocol_secret.rs` 也引用，所以对整个桥可见）。
pub(in crate::tui_bridge) mod methods {
    /// 全局搜索对话（能力 `threads.search`）：`{q, limit?}`，与图形版侧栏搜索同一份实现（标题、摘要、正文都搜，
    /// 置顶在前、再按更新时间倒序，含已归档对话，最多 200 条）。回 `{hits, limited}`，`hits[]` 每项逐字段同图形版的
    /// ThreadSearchHit：`{id, title, created_at, updated_at, is_pinned, msg_count, token_count, summary, workspace_uuid,
    /// snippet, matched_field, segment_id, archived_at}`（时间均为毫秒）；`matched_field` 取 `title` / `summary` /
    /// `content`，`archived_at` 有值表示已归档；`limited` 为真表示条数到了上限、可能还有更多。没有翻页游标。
    /// `q` 去掉首尾空白后为空回 `TUI_BRIDGE_SEARCH_QUERY_EMPTY`。
    pub const THREADS_SEARCH: &str = "threads.search";
    /// 已归档对话（能力 `threads.archive`）：`{q?, limit?}`。同图形版设置 › 已归档对话：只列自己归档过的对话，
    /// 最近归档的在前；`q` 按标题或所属项目名过滤（不分大小写），`limit` 默认 50、最多 500。回 `{items, more}`
    /// （`more` 为真表示还有没列出的），每项
    /// `{id, title, archived_at, updated_at, msg_count, workspace_uuid, project_name, restore_still_hidden}`；
    /// `restore_still_hidden` 为真表示所属项目也归档了，恢复对话后仍看不到，要先恢复项目。
    pub const THREADS_ARCHIVED_LIST: &str = "threads.archived.list";
    /// 归档 / 恢复对话（能力 `threads.archive`，写）：`{thread_ids, archived}`。归档时只要有一条在跑就整批拒绝
    /// （`ARCHIVE_THREAD_RUNNING`）；不存在的 id 跳过。回 `{changed, archived_at}`。
    pub const THREADS_ARCHIVE: &str = "threads.archive";
    /// 彻底删除一条已归档对话（能力 `threads.archive`，写）：`{thread_id, confirm?, confirm_text?}`。没带
    /// `confirm: true` 回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`，错误对象带 `thread: {id, title, archived_at}` 与
    /// `confirm_text`（对话标题，标题为空时是 id 去掉前缀后的前 8 位）；带了还要 `confirm_text` 一字不差，否则回
    /// `TUI_BRIDGE_CONFIRM_TEXT_MISMATCH`。没归档回 `THREAD_NOT_ARCHIVED`，不存在回 `ARCHIVE_TARGET_NOT_FOUND`。回
    /// `{purged, id}`。
    pub const THREADS_PURGE: &str = "threads.purge";
    /// 项目改名（能力 `workspaces.manage`，写）：`{uuid, name}`，回 `{}`。
    pub const WORKSPACES_RENAME: &str = "workspaces.rename";
    /// 置顶 / 取消置顶（能力 `workspaces.manage`，写）：`{uuid, pinned}`，回 `{}`。
    pub const WORKSPACES_PIN: &str = "workspaces.pin";
    /// 归档 / 恢复项目（能力 `workspaces.manage`，写）：`{uuid, archived}`，回 WorkspaceInfo。归档时名下有对话在跑
    /// 回 `ARCHIVE_THREAD_RUNNING`。归档只收起项目，名下对话、目录都不动。
    pub const WORKSPACES_ARCHIVE: &str = "workspaces.archive";
    /// 删除项目（能力 `workspaces.manage`，写）：`{uuid, confirm?, confirm_text?, current_workspace_uuid?}`。只从
    /// StablEdge 移除项目并删掉名下所有对话，**本机目录保留**。`current_workspace_uuid` 是终端当前所在的项目，等于
    /// `uuid` 时回 `TUI_BRIDGE_WORKSPACE_IN_USE`。没带 `confirm: true` 回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`，错误对象
    /// 带 `workspace: {uuid, name, path, kind, thread_count, keeps_directory}` 与 `confirm_text`（项目名）；带了还要
    /// `confirm_text` 一字不差，否则回 `TUI_BRIDGE_CONFIRM_TEXT_MISMATCH`。回 `{deleted, uuid, thread_count}`。
    pub const WORKSPACES_DELETE: &str = "workspaces.delete";
    /// 侧栏排序（能力 `workspaces.manage`，写）：`{uuids}`，侧栏可见项目的完整顺序（置顶段在前），回 `{}`；
    /// 不合法回 `WORKSPACE_ORDER_INVALID`。
    pub const WORKSPACES_ORDER: &str = "workspaces.order";
    /// 转联调组的候选（能力 `workspaces.manage`）：`{uuid}` → `{can_convert, reason, min, max, candidates[]}`，
    /// 每个候选 `{id, name, is_root, already_registered}`；`id` 是相对项目根的路径（根本身为 `.`），不外发绝对路径。
    /// 只有本地项目能转，否则回 `WORKSPACE_CONVERT_NOT_ELIGIBLE`。
    pub const WORKSPACES_CONVERT_CANDIDATES: &str = "workspaces.convert.candidates";
    /// 把本地项目原地转成联调组（能力 `workspaces.manage`，写）：`{uuid, members?: [{id, name?, role?}], confirm?}`。
    /// 不带 `members` 时全选候选（同图形版弹窗默认）；不认识的 id、个数不在 [min, max] 回 `WORKSPACE_COMPOSITE_MEMBER_INVALID`。
    /// 没带 `confirm: true` 回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`，错误对象带 `convert: {uuid, members[]}`。成功后
    /// 这个项目成为当前项目（同图形版）。回 WorkspaceInfo。
    pub const WORKSPACES_CONVERT: &str = "workspaces.convert";
    /// 新建联调组（能力 `workspaces.manage`，写）：`{name, members: [{workspace_uuid, name?, role?}]}`，成员是已登记的
    /// 本地或 SSH 项目，2～8 个，别名组内唯一；违例回 `WORKSPACE_COMPOSITE_MEMBER_INVALID`。成功后新联调组成为当前项目
    /// （同图形版）。回 WorkspaceInfo。
    pub const WORKSPACES_COMPOSITE_CREATE: &str = "workspaces.composite.create";
    /// 联调组成员（能力 `workspaces.manage`）：`{uuid}` → `{members[]}`，每项
    /// `{workspace_uuid, name, path, kind, ssh_profile_id, role_description}`，按组内顺序。
    pub const WORKSPACES_MEMBERS_LIST: &str = "workspaces.members.list";
    /// 整体替换联调组成员（能力 `workspaces.manage`，写）：`{uuid, members: [{workspace_uuid, name?, role?}]}`，
    /// 增、删、改职责、重排都走这一条，约束同新建。回 WorkspaceInfo。
    pub const WORKSPACES_MEMBERS_SET: &str = "workspaces.members.set";
    /// 项目重定位预览（能力 `workspaces.relocate`）：`{uuid, path}`（新目录的本机绝对路径）→ `{plan}`，`plan` 原样是
    /// 图形版的 WorkspaceReconcilePlan；什么都不写。拒绝原因回 `WORKSPACE_RELOCATE_*`（错误对象带 `details`）。
    pub const WORKSPACES_RELOCATE_PREVIEW: &str = "workspaces.relocate.preview";
    /// 项目重定位确认（能力 `workspaces.relocate`，写）：`{plan, confirm?, restore_archived?}`，`plan` 原样交回预览拿到的
    /// 那份。没带 `confirm: true` 回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`（带 `plan`）；预览之后目录变了回
    /// `WORKSPACE_RELOCATE_PLAN_STALE`，重新预览。回图形版的 WorkspaceReconcileApplyResult。
    pub const WORKSPACES_RELOCATE: &str = "workspaces.relocate";
    /// 登记 SSH 远程项目（能力 `remote.hosts`，写）：`{profile_id, remote_path, name?}`。宿主经 SFTP 确认目录、复用或
    /// 写入远端 `.sd` 标记，成功后这个项目成为当前项目（同图形版）。回 WorkspaceInfo。
    pub const WORKSPACES_REGISTER_REMOTE: &str = "workspaces.register_remote";
    /// SSH 主机列表（能力 `remote.hosts`）：`{}` → `{hosts[]}`，每项
    /// `{id, name, host, port, username, auth_method, private_key_path, has_secret, created_at, updated_at}`；凭据永不回传。
    pub const REMOTE_HOSTS_LIST: &str = "remote.hosts.list";
    /// 新建或修改 SSH 主机（能力 `remote.hosts`，写）：`{id?, name, host, port, username, auth_method, private_key_path?,
    /// secret?}`，`auth_method` 取 `password` / `key`。`secret`（密码或私钥口令）只进系统凭据管理器，不落库、不写日志；
    /// 不给时保留原凭据。回主机项。
    pub const REMOTE_HOSTS_UPSERT: &str = "remote.hosts.upsert";
    /// 删除 SSH 主机（能力 `remote.hosts`，写）：`{id, confirm?}`，连同凭据与密钥远端授权一起删；没带 `confirm: true`
    /// 回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`（带 `host`）。回 `{deleted, id}`。
    pub const REMOTE_HOSTS_DELETE: &str = "remote.hosts.delete";
    /// 测试连接（能力 `remote.hosts`）：`{id}` 测已保存的主机，或 `{draft: {...同 upsert}}` 测还没保存的表单（不落库、
    /// 不写凭据）。回 `{status, fingerprint, key_type, message}`：`status` 取 `ok` / `unknown_host`（首次连接，带指纹待确认）
    /// / `host_key_mismatch`（指纹变了，阻断）。认证失败等回服务层的 `SSH_*`。
    pub const REMOTE_HOSTS_TEST: &str = "remote.hosts.test";
    /// 信任主机指纹（能力 `remote.hosts`，写）：`{id | draft, fingerprint}`。宿主先重新测一次：已信任回 `{status: "ok"}`；
    /// 首次连接且指纹与给的一致才写入（回 `{status: "trusted", fingerprint, key_type}`）；指纹变了一律不替换，回
    /// `SSH_HOST_KEY_MISMATCH`（带 `fingerprint`、`key_type`）；首次连接但指纹与给的不同回 `TUI_BRIDGE_REMOTE_FINGERPRINT_STALE`。
    pub const REMOTE_HOSTS_TRUST: &str = "remote.hosts.trust";
    /// 浏览远端目录（能力 `remote.hosts`）：`{profile_id, path?}`（不给时从 `/` 开始，同图形版）→ `{path, entries[]}`，
    /// 每项 `{name, path, is_dir}`。
    pub const REMOTE_DIR_LIST: &str = "remote.dir.list";
}

/// 桥自己的错误码（§91）；服务层的错误照搬它们自己的 code。`CONFIRM_TEXT_MISMATCH` 也给存储族
/// （`storage.rs`：插件数据迁移、清过期产出、清无主影子仓库）用，故对整个桥可见。
pub(in crate::tui_bridge) mod codes {
    /// 确认时带的 `confirm_text` 与确认卡要求的不一致（彻底删除对话、删除项目）；什么都没删。
    /// 处理：提示用户照确认卡上的文字原样输入后再试。
    pub const CONFIRM_TEXT_MISMATCH: &str = "TUI_BRIDGE_CONFIRM_TEXT_MISMATCH";
    /// 要删的项目是终端当前所在的项目（`current_workspace_uuid`）；什么都没删。
    /// 处理：提示用户先切到别的项目或离开这个项目（`/new`）再删。
    pub const WORKSPACE_IN_USE: &str = "TUI_BRIDGE_WORKSPACE_IN_USE";
    /// `threads.search` 的 `q` 为空（去掉首尾空白后）。
    /// 处理：提示用户输入要搜的词。
    pub const SEARCH_QUERY_EMPTY: &str = "TUI_BRIDGE_SEARCH_QUERY_EMPTY";
    /// 信任指纹时，主机现在报的指纹与用户看过的不一致（中间换了钥匙）；什么都没写。错误对象带新的 `fingerprint`、
    /// `key_type`。
    /// 处理：把新指纹给用户核对，确认后用新指纹重新 `remote.hosts.trust`。
    pub const REMOTE_FINGERPRINT_STALE: &str = "TUI_BRIDGE_REMOTE_FINGERPRINT_STALE";
}

/// 能力串（`hello.host.capabilities`）：客户端据此显示 `/search`、`/archived`、`/project`、`/ssh`。
pub(super) const CAPABILITIES: [&str; 5] = [
    "threads.search",
    "threads.archive",
    "workspaces.manage",
    "workspaces.relocate",
    "remote.hosts",
];

/// `manage_changed` 的 `kind`。
pub(super) mod kinds {
    /// 项目列表变了（改名、置顶、归档、删除、排序、联调组、重定位、远程项目）。
    pub const WORKSPACES: &str = "workspaces";
    /// 已归档对话变了（归档、恢复、彻底删除）。
    pub const ARCHIVED_THREADS: &str = "archived_threads";
    /// SSH 主机列表变了。
    pub const REMOTE_HOSTS: &str = "remote_hosts";
}
