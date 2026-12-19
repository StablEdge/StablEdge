//! 用户数据存储域静态注册表。
//!
//! S0 阶段只冻结协议和清册；运行时恢复、合并与 Reset 在后续批次按此表实现。

#[path = "registry_compact.rs"]
mod registry;
mod types;

// 清册版本号（`STORAGE_DOMAIN_REGISTRY_VERSION`，定义在 `registry_compact.rs`）逐版记录：
// v14（0.4.5 Skill 合集）：user.db 三张表；v15（0.4.5 W4a）：本地 CLI 登记表 `user.cli_tools`；
// v16（0.4.5）：对话索引行号映射表 `user.conversation_visible_fts_key`；v17（0.4.5 对话定时，user.db v65）：
//   `user.thread_schedule` / `user.thread_schedule_run`；v18（Q-87）：Skill 运行快照缓存 `user.skill_snapshot_cache`。
// v19（Q-94）：快照缓存挪到 user_root 之外的 `<local_app_dir>/ss/<account_key>`，旧位置登记为 `user.legacy_skill_snapshot_cache`。
// v20（0.4.5 密钥变量分组 Q-84，user.db v66）：`user.secret_env_group` / `user.secret_env_group_member`；
//   v21（Q459，user.db v67）：插件发起 Agent 的审计表 `user.plugin_agent_run`。
// v22（功力包，user.db v68）：`user.power_pack` / `user.power_pack_member`；v23（0.4.5 Excel Canvas）：`user.office_xlsx_tmp`。
// v24（无钥匙串）：凭据文件目录 `machine.keyring_file_vault`；Windows 凭据管理器报 1312、Linux 无窗口宿主启动时钥匙串不能用时用。
//   Linux 线原先把它登记为 v27（路径 `<config_dir>/credentials`），合入 046-2 后只登记这一次，路径按平台分别写明。
// v25（0.4.6 外部操作审计 P11，issues.db v12）：Agent 上下文包目录 `user.ext_audit_context`、设备密钥 `keyring.ext_audit_context_key`。
// v26（0.4.6 用户主题）：账号级 `user.ui_theme` 与设备级登录页主题 `machine.login_theme`，都只存本机。
// v27（Q-286-3）：未发出消息 `user.thread_outbox`（开库幂等建表、不升 user.db 版本；含用户正文，敏感、不可重建，送达或删对话即删）。
// v28（0.4.7 侧栏分组，纯终端线原为 v27，合入 046-2 时与 v27 撞号顺延）：`user.sidebar_folder` / `user.thread_folder`，
//   开库幂等建表、不升 user.db 版本；用户整理的、不可重建，只有分组名与 id，不敏感。
// 以下是 Linux 线的域，合入 046-2 时按原顺序顺延到 v28 之后：
// v29（Linux 沙箱，原 v24）：Skill 脚本调用临时目录 `machine.sandbox_tmp`（只在 Linux 上有）。
// v30（Linux，原 v25）：sidecar、渠道连接器的解包目录 `machine.unpack_tmp`（只在 Linux 上有）。
// v31（Linux 钥匙串，原 v26）：退出时没删掉的会话条目账本 `machine.keyring_pending_deletes`。
// v32（Linux 无钥匙串，原 v28）：凭据存文件时另记一本待删账本 `machine.keyring_file_pending_deletes`。
pub use registry::{STORAGE_DOMAINS, STORAGE_DOMAIN_REGISTRY_VERSION};
#[allow(unused_imports)]
pub use types::{
    AdapterKind, ConflictPolicy, Lifecycle, MergeStrategy, RollbackStrategy, ScanStrategy,
    ScopeKind, SnapshotStrategy, StorageDomainDefinition,
};

#[cfg(test)]
#[path = "registry_local_app_dir_tests.rs"]
mod local_app_dir_tests;
#[cfg(test)]
#[path = "registry_tests.rs"]
mod tests;
