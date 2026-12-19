//! 已知持久化数据域的静态清册。策略由受限 adapter 推导，例外通过依赖显式表达。

use super::types::*;

// 版本号逐版记录见 `mod.rs`（v14 起）；新增或改域时在那里追加一行并把这里加一。
pub const STORAGE_DOMAIN_REGISTRY_VERSION: u32 = 32;

/// 域的生命周期与处置属性；凭据依赖默认为空，个别域用结构体更新语法补充。
struct DomainTraits {
    credential_dependency: Option<&'static str>,
    lifecycle: Lifecycle,
    rebuildable: bool,
    sensitive: bool,
}

const fn traits(lifecycle: Lifecycle, rebuildable: bool, sensitive: bool) -> DomainTraits {
    DomainTraits {
        credential_dependency: None,
        lifecycle,
        rebuildable,
        sensitive,
    }
}

const fn domain(
    id: &'static str,
    owner: &'static str,
    scope: ScopeKind,
    adapter: AdapterKind,
    location: &'static str,
    dependencies: &'static [&'static str],
    traits: DomainTraits,
) -> StorageDomainDefinition {
    let (scan, snapshot, merge, conflict, rollback) = match adapter {
        AdapterKind::MachineRouting => (
            ScanStrategy::FilesystemMetadata,
            SnapshotStrategy::MetadataOnly,
            MergeStrategy::None,
            ConflictPolicy::Refuse,
            RollbackStrategy::PreserveSource,
        ),
        AdapterKind::Sqlite => (
            ScanStrategy::ReadOnlySqlite,
            SnapshotStrategy::CopyFile,
            MergeStrategy::None,
            ConflictPolicy::Refuse,
            RollbackStrategy::PreserveSource,
        ),
        AdapterKind::Directory => (
            ScanStrategy::FilesystemMetadata,
            SnapshotStrategy::CopyTree,
            MergeStrategy::None,
            ConflictPolicy::Refuse,
            RollbackStrategy::PreserveSource,
        ),
        AdapterKind::JsonFile => (
            ScanStrategy::FilesystemMetadata,
            SnapshotStrategy::CopyFile,
            MergeStrategy::None,
            ConflictPolicy::Refuse,
            RollbackStrategy::PreserveSource,
        ),
        AdapterKind::Keyring => (
            ScanStrategy::ExistenceOnly,
            SnapshotStrategy::Unsupported,
            MergeStrategy::None,
            ConflictPolicy::Refuse,
            RollbackStrategy::NotApplicable,
        ),
        AdapterKind::FrontendStorage => (
            ScanStrategy::FrontendManifest,
            SnapshotStrategy::MetadataOnly,
            MergeStrategy::None,
            ConflictPolicy::Refuse,
            RollbackStrategy::NotApplicable,
        ),
        AdapterKind::ExternalReference => (
            ScanStrategy::ExternalReference,
            SnapshotStrategy::MetadataOnly,
            MergeStrategy::ReferenceOnly,
            ConflictPolicy::Refuse,
            RollbackStrategy::PreserveSource,
        ),
        AdapterKind::Composite => (
            ScanStrategy::Composite,
            SnapshotStrategy::Unsupported,
            MergeStrategy::Composite,
            ConflictPolicy::Manual,
            RollbackStrategy::RestoreSnapshot,
        ),
    };
    StorageDomainDefinition {
        id,
        owner,
        scope,
        adapter,
        location,
        conflict_key: location,
        dependencies,
        credential_dependency: traits.credential_dependency,
        scan,
        snapshot,
        merge,
        conflict,
        rollback,
        reset_behavior: match scope {
            ScopeKind::Machine => "preserve-machine",
            ScopeKind::TenantUser => "delete-with-user",
            ScopeKind::Keyring => "credential-registry",
            ScopeKind::Frontend => "clear-by-registry",
            ScopeKind::External => "never-delete-target",
        },
        rebuildable: traits.rebuildable,
        sensitive: traits.sensitive,
        lifecycle: traits.lifecycle,
    }
}

const fn recoverable_domain(
    id: &'static str,
    owner: &'static str,
    adapter: AdapterKind,
    location: &'static str,
    dependencies: &'static [&'static str],
    sensitive: bool,
) -> StorageDomainDefinition {
    let mut definition = domain(
        id,
        owner,
        ScopeKind::TenantUser,
        adapter,
        location,
        dependencies,
        traits(Lifecycle::Active, false, sensitive),
    );
    definition.merge = match adapter {
        AdapterKind::Sqlite => MergeStrategy::SqliteByDomain,
        AdapterKind::Directory | AdapterKind::JsonFile => MergeStrategy::FilesystemByDomain,
        _ => definition.merge,
    };
    definition.conflict = ConflictPolicy::KeepTarget;
    definition.rollback = RollbackStrategy::RestoreSnapshot;
    definition
}

const fn credential_recoverable_domain(
    id: &'static str,
    owner: &'static str,
    location: &'static str,
    credential_dependency: &'static str,
    sensitive: bool,
) -> StorageDomainDefinition {
    let mut definition =
        recoverable_domain(id, owner, AdapterKind::Sqlite, location, &[], sensitive);
    definition.credential_dependency = Some(credential_dependency);
    definition
}

use AdapterKind::{
    Composite, Directory, ExternalReference, FrontendStorage, JsonFile, Keyring as KeyringAdapter,
    MachineRouting, Sqlite,
};
use Lifecycle::*;
use ScopeKind::{External, Frontend, Keyring as KeyringScope, Machine, TenantUser};

#[rustfmt::skip]
pub static STORAGE_DOMAINS: &[StorageDomainDefinition] = &[
    domain("machine.system_db", "host.identity", Machine, MachineRouting, "<config_dir>/system.db", &[], traits(Active, false, true)),
    domain("machine.legacy_auth", "host.auth", Machine, MachineRouting, "<config_dir>/auth.json", &[], traits(Legacy, false, true)),
    domain("machine.legacy_device_id", "host.device", Machine, MachineRouting, "<config_dir>/device_id", &[], traits(Legacy, false, true)),
    domain("machine.v0_migration_state", "host.scope", Machine, MachineRouting, "<config_dir>/tenants/*/users/.migrating_from_v0-*.pending", &[], traits(Active, false, true)),
    domain("machine.launch_integrity_baseline", "host.storage", Machine, JsonFile, "<config_dir>/launch-integrity-v1.json", &["machine.system_db"], traits(Active, true, false)),
    domain("machine.recovery_sessions", "host.recovery", Machine, MachineRouting, "<config_dir>/recovery_sessions", &[], traits(Active, false, true)),
    domain("machine.browser_profile_detection", "host.browser", Machine, JsonFile, "<config_dir>/browser-legacy-profile-detection-v1.json", &[], traits(Active, false, false)),
    domain("machine.browser_profile_pending", "host.browser", Machine, JsonFile, "<config_dir>/browser-profile-migration-v1.json", &["machine.browser_profile_detection"], traits(Active, false, true)),
    // v31（Linux 钥匙串，原 v26）：只记钥匙串条目名、不记凭据；丢了的话退出时没删掉的会话会重新读得出来，所以不可重建；条目名带账号哈希，按敏感处理。
    domain("machine.keyring_pending_deletes", "host.auth", Machine, JsonFile, "<config_dir>/keyring-pending-deletes-v1.json", &["keyring.auth_session"], traits(Active, false, true)),
    // v24（无钥匙串；Linux 线原 v27）：Linux 只有无窗口宿主（纯终端宿主或 --headless）启动时钥匙串不能用才用（SSH、纯控制台时锁着也算）（目录 0700、文件 0600、读前核对属主与权限、卸载不清）；Windows 启动时探到 1312 才用（放 %LOCALAPPDATA% 不随漫游，ACL 仅本人与 SYSTEM）。所有 keyring.* 域的条目都落在这里（服务名一个子目录、条目一个 JSON、不加密）；Linux 与系统钥匙串互相接（存钥匙串的进程读到这里有就抄进钥匙串，文件留到退出登录；存文件的进程在钥匙串能用时从钥匙串抄过来），Windows 不互相迁移；丢了等于丢凭据，不可重建；敏感。
    domain("machine.keyring_file_vault", "host.auth", Machine, Directory, if cfg!(windows) { "<local_app_dir>/credentials" } else { "<config_dir>/credentials" }, &[], traits(Active, false, true)),
    // v32（Linux 无钥匙串，原 v28）：凭据存文件时的待删账本，与 v31 那本分开（条目名相同，共用会被另一边误划）；其余同 v31。
    domain("machine.keyring_file_pending_deletes", "host.auth", Machine, JsonFile, "<config_dir>/keyring-file-pending-deletes-v1.json", &["keyring.auth_session"], traits(Active, false, true)),
    // v13（0.4.5 S8）：本机日志与模型请求记录。
    domain("machine.logs", "host.observability", Machine, Directory, "<config_dir>/logs", &[], traits(Active, true, true)),
    domain("machine.llm_captures", "sidecar.llm_proxy", Machine, Directory, "<config_dir>/logs/llm-captures", &["machine.logs"], traits(Active, true, true)),
    // v29（Linux 沙箱，原 v24）：Skill 脚本每次调用的临时目录（沙箱里的 HOME、TMPDIR、/dev/shm），执行完即删，残留在进程首次使用时清；只在 Linux 上有，不分账号；含脚本运行时写的任意内容，敏感。
    domain("machine.sandbox_tmp", "host.skill_script", Machine, Directory, "<local_app_dir>/sandbox-tmp", &[], traits(Active, true, true)),
    // v30（Linux，原 v25）：sidecar、渠道连接器每次启动的解包目录（PyInstaller 的 _MEI），进程退出后即删，残留在宿主启动时后台清；只在 Linux 上有，不分账号；只有安装包里的代码和资源，不含用户数据。
    domain("machine.unpack_tmp", "host.sidecar", Machine, Directory, "<local_app_dir>/unpack-tmp", &[], traits(Active, true, false)),
    // v26：登录页与启动动画的设备级主题副本（自包含，从账号主题复制而来）；换账号不清，应用重置和卸载时清。仅本机。
    domain("machine.login_theme", "host.ui_preferences", Machine, Directory, "<config_dir>/login-theme", &[], traits(Active, false, false)),
    recoverable_domain("user.primary_db", "host.storage", Sqlite, "<user_root>/user.db", &[], true),
    domain("user.upgrade_backups", "host.storage", TenantUser, Directory, "<user_root>/upgrade_backups", &["user.primary_db"], traits(Active, false, true)),
    domain("user.scope_claim_marker", "host.identity", TenantUser, JsonFile, "<user_root>/.claimed_by_account", &["machine.system_db"], traits(Active, false, true)),
    domain("user.v0_migration_sentinel", "host.scope", TenantUser, JsonFile, "<user_root>/.migrated_from_v0", &["machine.v0_migration_state"], traits(Active, false, true)),
    recoverable_domain("user.ui_prefs_db", "host.ui_preferences", Sqlite, "<user_root>/ui_prefs.db", &[], false),
    recoverable_domain("user.ui_font", "host.ui_preferences", Directory, "<user_root>/fonts", &[], false),
    // v26：用户主题包（规范化 manifest + 哈希命名资源 + active.json）；随账号删。仅本机，不进任何同步 / 备份清单。
    recoverable_domain("user.ui_theme", "host.ui_preferences", Directory, "<user_root>/themes", &[], false),
    recoverable_domain("user.focus_db", "host.focus", Sqlite, "<user_root>/focus.db", &[], true),
    recoverable_domain("user.team_db", "host.team", Sqlite, "<user_root>/team.db", &[], true),
    recoverable_domain("user.issues_db", "host.issues", Sqlite, "<user_root>/issues.db", &[], true),
    recoverable_domain("user.tap_db", "host.tap", Sqlite, "<user_root>/tap.db", &[], false),
    credential_recoverable_domain("user.browser_credentials_db", "host.browser_credentials", "<user_root>/browser_credentials.db", "keyring.browser_vault_key", true),
    recoverable_domain("user.browser_history_db", "host.tap", Sqlite, "<user_root>/browser_history.db", &[], true),
    recoverable_domain("user.browser_stats_db", "host.tap", Sqlite, "<user_root>/browser_stats.db", &["user.browser_history_db"], true),
    recoverable_domain("user.llm_usage_db", "sidecar.usage", Sqlite, "<user_root>/llm_usage.db", &[], true),
    recoverable_domain("user.harness_state_db", "sidecar.harness", Sqlite, "<user_root>/harness_state.db", &[], false),
    domain("user.legacy_terminal_history_db", "host.terminal", TenantUser, Sqlite, "<user_root>/terminal_history.db", &[], traits(Legacy, false, true)),
    recoverable_domain("user.conversations", "host.chat", Directory, "<user_root>/conversations", &["user.primary_db"], true),
    recoverable_domain("user.skills", "host.skills", Directory, "<user_root>/skills", &[], true),
    recoverable_domain("user.tasks", "host.tasks", Directory, "<user_root>/tasks", &[], true),
    domain("user.workflows", "host.workflows", TenantUser, Directory, "<user_root>/workflows", &[], traits(Legacy, false, false)),
    recoverable_domain("user.memory_files", "host.memory", Directory, "<user_root>/memory", &["user.primary_db"], true),
    domain("user.runtime", "host.runtime", TenantUser, Directory, "<user_root>/runtime", &[], traits(Active, true, false)),
    domain("user.ai_runtime", "host.ai_runtime", TenantUser, Directory, "<user_root>/runtime/ai", &["user.runtime"], traits(Active, true, false)),
    domain("user.sidecar_cache", "sidecar.runtime", TenantUser, Directory, "<user_root>/cache", &[], traits(Active, true, true)),
    domain("user.sidecar_llm_audit", "sidecar.audit", TenantUser, Sqlite, "<user_root>/cache/llm_payload_audit/llm_audit.db", &["user.sidecar_cache"], traits(Active, true, true)),
    domain("user.skill_install_staging", "host.skills", TenantUser, Directory, "<user_root>/cache/skill_install", &["user.sidecar_cache"], traits(Active, true, true)),
    // v18（Q-87）：已校验的 Skill 运行快照，按 dir_hash 复用、LRU 2 GiB 封顶；可随时从源目录重建，含 Skill 脚本源码。
    // v19（Q-94）：在 user_root 之外（本机应用目录，按账号短哈希分目录），删 user_root 带不走；storage reset 按账号单独放锁清理。
    domain("user.skill_snapshot_cache", "host.skill_script", TenantUser, Directory, "<local_app_dir>/ss/<account_key>", &[], traits(Active, true, true)),
    // v19（Q-94）：升级前的快照缓存位置；本版首次运行 / 授权时放锁删除，也随 user_root 一并删除。
    domain("user.legacy_skill_snapshot_cache", "host.skill_script", TenantUser, Directory, crate::security::skill_script::snapshot_cache::LEGACY_CACHE_LOCATION, &[], traits(Legacy, true, true)),
    domain("user.plugin_packages", "host.plugins", TenantUser, Directory, "<user_root>/plugin", &["user.primary_db"], traits(Active, false, true)),
    domain("user.plugin_data", "host.plugins", TenantUser, Directory, "<user_root>/plugindata", &["user.primary_db"], DomainTraits { credential_dependency: Some("keyring.plugin_credentials"), ..traits(Active, false, true) }),
    domain("user.browser_identities", "host.browser", TenantUser, Directory, "<user_root>/browser_identities", &[], traits(Active, false, true)),
    domain("user.agent_browser", "host.agent_browser", TenantUser, Directory, "<user_root>/agent_browser", &[], traits(Active, false, true)),
    domain("user.subagent_worktrees", "host.git_worktree", TenantUser, Directory, "<user_root>/worktrees", &["user.primary_db"], traits(Active, true, false)),
    domain("user.cicd", "host.cicd", TenantUser, Directory, "<user_root>/cicd", &[], traits(Active, true, false)),
    domain("user.secret_env_index", "host.secret_env", TenantUser, Directory, "<user_root>/secret_env", &[], traits(Active, false, false)),
    domain("user.mcp_work", "host.mcp", TenantUser, Directory, "<user_root>/mcp/work", &["user.primary_db"], traits(Active, true, false)),
    domain("user.mcp_diagnostics", "host.mcp", TenantUser, Directory, "<user_root>/mcp/diagnostics", &[], traits(Active, true, true)),
    domain("user.edit_cache", "host.editor", TenantUser, Directory, "<user_root>/cache/edits", &[], traits(Active, true, false)),
    domain("user.cloud_open_cache", "host.cloud_open", TenantUser, Directory, "<user_root>/cache/cloud-open", &["user.sidecar_cache"], traits(Active, true, true)),
    // v13（0.4.5 S8）：Office 版本快照；两张 user.db 表按表登记（`#表名`），只元数据、随 user.db 一起快照。
    domain("user.office_versions", "host.office_version", TenantUser, Directory, "<user_root>/cache/office_versions", &["user.sidecar_cache"], traits(Active, false, true)),
    // v23（0.4.5 Excel Canvas）：保存临时输出 save/ 与大表落盘 spill/，内容是工作簿副本（敏感）；本进程首次使用时整目录清空，可重建。
    domain("user.office_xlsx_tmp", "host.office_xlsx", TenantUser, Directory, "<user_root>/cache/office_xlsx_tmp", &["user.sidecar_cache"], traits(Active, true, true)),
    domain("user.thread_backup", "host.chat", TenantUser, MachineRouting, "<user_root>/user.db#thread_backup", &["user.primary_db"], traits(Active, false, true)),
    domain("user.subagent_checkpoint", "host.subagent", TenantUser, MachineRouting, "<user_root>/user.db#subagent_checkpoint", &["user.primary_db"], traits(Active, false, true)),
    // v14（0.4.5 Skill 合集，user.db v64）：三张表按表登记，只元数据、随 user.db 一起快照；只含 Skill 名与 CLI / MCP 名，不敏感。
    domain("user.skill_bundle", "host.skills", TenantUser, MachineRouting, "<user_root>/user.db#skill_bundle", &["user.primary_db"], traits(Active, false, false)),
    domain("user.skill_bundle_member", "host.skills", TenantUser, MachineRouting, "<user_root>/user.db#skill_bundle_member", &["user.primary_db"], traits(Active, false, false)),
    domain("user.skill_ability_link", "host.skills", TenantUser, MachineRouting, "<user_root>/user.db#skill_ability_link", &["user.primary_db"], traits(Active, false, false)),
    // v17（0.4.5 对话定时，user.db v65）：两张表按表登记，随 user.db 一起快照；含用户写的 prompt 与运行摘要，敏感、不可重建，长期保留。
    domain("user.thread_schedule", "host.task_sched", TenantUser, MachineRouting, "<user_root>/user.db#thread_schedule", &["user.primary_db"], traits(Active, false, true)),
    domain("user.thread_schedule_run", "host.task_sched", TenantUser, MachineRouting, "<user_root>/user.db#thread_schedule_run", &["user.primary_db"], traits(Active, false, true)),
    // v18（0.4.5 密钥变量分组，user.db v66）：两张表按表登记，随 user.db 一起快照；只含组名与变量名（无值），不敏感；用户起的组名重建不回来。
    domain("user.secret_env_group", "host.secret_env", TenantUser, MachineRouting, "<user_root>/user.db#secret_env_group", &["user.primary_db"], traits(Active, false, false)),
    domain("user.secret_env_group_member", "host.secret_env", TenantUser, MachineRouting, "<user_root>/user.db#secret_env_group_member", &["user.primary_db"], traits(Active, false, false)),
    // v21（Q459，user.db v67）：插件发起 Agent 的审计行，含对话 id 与点名的 Skill / 能力名，敏感、不可重建；保留 30 天。
    domain("user.plugin_agent_run", "host.plugins", TenantUser, MachineRouting, "<user_root>/user.db#plugin_agent_run", &["user.primary_db"], traits(Active, false, true)),
    // v22（user.db v68）：功力包与成员清单，用户整理的、不可重建；只有能力名与说明，不敏感。
    domain("user.power_pack", "host.skills", TenantUser, MachineRouting, "<user_root>/user.db#power_pack", &["user.primary_db"], traits(Active, false, false)),
    domain("user.power_pack_member", "host.skills", TenantUser, MachineRouting, "<user_root>/user.db#power_pack_member", &["user.primary_db"], traits(Active, false, false)),
    domain("user.sidebar_folder", "host.chat", TenantUser, MachineRouting, "<user_root>/user.db#sidebar_folder", &["user.primary_db"], traits(Active, false, false)),
    domain("user.thread_folder", "host.chat", TenantUser, MachineRouting, "<user_root>/user.db#thread_folder", &["user.primary_db"], traits(Active, false, false)),
    // v16（0.4.5）：对话索引的行号映射表。开库幂等创建、可随时从 FTS 重建的派生索引（不升 user.db 版本）；只有 rowid 与线程 / 段 id，不含正文。
    domain("user.conversation_visible_fts_key", "host.chat", TenantUser, MachineRouting, "<user_root>/user.db#conversation_visible_fts_key", &["user.primary_db"], traits(Active, true, false)),
    domain("user.thread_outbox", "host.chat", TenantUser, MachineRouting, "<user_root>/user.db#thread_outbox", &["user.primary_db"], traits(Active, false, true)),
    domain("user.enterprise_scripts", "host.enterprise_skills", TenantUser, Directory, "<user_root>/enterprise_scripts", &["user.primary_db"], traits(Active, false, true)),
    domain("user.image_payloads", "sidecar.image", TenantUser, Directory, "<user_root>/image_payloads", &[], traits(Active, false, true)),
    domain("user.voice_enrollment", "sidecar.voice", TenantUser, Directory, "<user_root>/voice_enrollment", &[], traits(Planned, false, true)),
    recoverable_domain("user.general_settings", "sidecar.settings", JsonFile, "<user_root>/general_settings.json", &[], true),
    recoverable_domain("user.web_research_prefs", "host.web_research", JsonFile, "<user_root>/web_research_prefs.json", &[], false),
    // v15（0.4.5 W4a）：本地 CLI 登记表；只有名称 / 路径 / 版本 / 用途 / 密钥变量名（无值），用户填的用途扫描重建不回来。
    domain("user.cli_tools", "host.cli", TenantUser, JsonFile, "<user_root>/cli_tools.json", &[], traits(Active, false, false)),
    // v25（P11）：Agent 上下文包（gzip 的对话片段，已打码），上传成功 / 被拒 / 丢弃即删，积压 200 MiB / 30 天封顶；含对话内容，敏感、不可重建，不进数据找回。
    domain("user.ext_audit_context", "host.issues", TenantUser, Directory, "<user_root>/audit-context", &["user.issues_db"], traits(Active, false, true)),
    domain("user.legacy_preferences", "host.user_config", TenantUser, JsonFile, "<user_root>/preferences.json", &[], traits(Legacy, false, true)),
    domain("keyring.auth_session", "host.auth", KeyringScope, KeyringAdapter, "{tenant}:{user}:session", &[], traits(Active, false, true)),
    domain("keyring.model_api_keys", "host.models", KeyringScope, KeyringAdapter, "{provider}", &[], traits(Active, false, true)),
    domain("keyring.browser_vault_key", "host.browser_credentials", KeyringScope, KeyringAdapter, "browser_credential_vault_key", &[], traits(Active, false, true)),
    domain("keyring.plugin_credentials", "host.plugins", KeyringScope, KeyringAdapter, "{tenant}:{user}:plugin:{plugin}:{slot}", &[], traits(Active, false, true)),
    domain("keyring.channel_secrets", "host.channels", KeyringScope, KeyringAdapter, "{tenant}:{user}:channel:{provider}:{account}", &[], traits(Active, false, true)),
    domain("keyring.ssh_secrets", "host.ssh", KeyringScope, KeyringAdapter, "{tenant}:{user}:{slot}:{profile}", &[], traits(Active, false, true)),
    domain("keyring.mcp_secrets", "host.mcp", KeyringScope, KeyringAdapter, "{tenant}:{user}:mcp:{server}:{slot}", &[], traits(Active, false, true)),
    domain("keyring.plugin_creator_seed", "host.plugin_studio", KeyringScope, KeyringAdapter, "plugin_creator_ed25519_seed_v1", &[], traits(Active, false, true)),
    // Q-104 受信设备凭证：按 UB 源站 + 账号哈希命名、不分租户；不进 credential_registry，重置应用按当前会话账号精确清除（device_trust::purge）。
    // 不登记为可重建：丢了虽然下次登录成功会重新下发，但本地无法自行恢复原值，而且这期间会失去锁定隔离；keyring 域一律不可重建。
    domain("keyring.device_trust", "host.auth", KeyringScope, KeyringAdapter, "device_trust:v1:{token|alias}:{hash}", &[], traits(Active, false, true)),
    // v25（P11）：算 context_thread_key 的 32 字节设备密钥，按账号哈希分条；重置应用不清（清了同一对话的上下文链会断）。
    domain("keyring.ext_audit_context_key", "host.issues", KeyringScope, KeyringAdapter, "audit-context|{user_hash}|thread-key", &[], traits(Active, false, true)),
    domain("frontend.storage_keys", "frontend.platform", Frontend, FrontendStorage, "src/platform/storage.ts#STORAGE_KEY", &[], traits(Active, false, true)),
    domain("frontend.persist_keys", "frontend.stores", Frontend, FrontendStorage, "src/platform/storage.ts#PERSIST_KEY", &[], traits(Active, false, false)),
    domain("frontend.dynamic_keys", "frontend.workspace", Frontend, FrontendStorage, "src/platform/storage.ts#DYNAMIC_STORAGE_KEY", &[], traits(Active, false, false)),
    domain("external.knowledge_base", "host.knowledge", External, ExternalReference, "user_config.knowledge_base_path", &[], traits(Active, false, true)),
    domain("external.plugin_data", "host.plugins", External, ExternalReference, "user_config.plugin_data_path", &[], traits(Active, false, true)),
    domain("external.workspace_paths", "host.workspace", External, ExternalReference, "user.db.workspace.path", &["user.primary_db"], traits(Active, false, true)),
    domain("external.task_outputs", "host.tasks", External, ExternalReference, "task/output references", &[], traits(Active, false, true)),
    domain("composite.enterprise_skill", "host.enterprise_skills", TenantUser, Composite, "user.db + enterprise_scripts", &["user.primary_db", "user.enterprise_scripts"], traits(Active, false, true)),
    domain("composite.browser_vault", "host.browser_credentials", TenantUser, Composite, "browser_credentials.db + keyring", &["user.browser_credentials_db", "keyring.browser_vault_key"], traits(Active, false, true)),
    domain("composite.plugin_runtime", "host.plugins", TenantUser, Composite, "user.db + plugin + plugindata + keyring", &["user.primary_db", "user.plugin_packages", "user.plugin_data", "keyring.plugin_credentials"], traits(Active, false, true)),
];
