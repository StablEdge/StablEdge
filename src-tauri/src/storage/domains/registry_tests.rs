use super::*;
use std::collections::HashSet;

use crate::storage::db::USER_DB_FILE;

/// 登记表里账号目录的占位符。
const USER_ROOT_TOKEN: &str = "<user_root>";
/// 按表登记的域：`#` 前是所在的库文件，后是表名（同 `storage::reset` 的约定）。
const TABLE_FRAGMENT: char = '#';

#[test]
fn registry_ids_are_unique_and_versioned() {
    const { assert!(STORAGE_DOMAIN_REGISTRY_VERSION > 0) };
    let mut ids = HashSet::new();
    for domain in STORAGE_DOMAINS {
        assert!(!domain.id.trim().is_empty());
        assert!(ids.insert(domain.id), "duplicate domain id: {}", domain.id);
        assert!(
            !domain.owner.trim().is_empty(),
            "{} has no owner",
            domain.id
        );
        assert!(
            !domain.location.trim().is_empty(),
            "{} has no location",
            domain.id
        );
        assert!(
            !domain.conflict_key.trim().is_empty(),
            "{} has no conflict key",
            domain.id
        );
    }
}

#[test]
fn dependencies_reference_registered_domains() {
    let ids: HashSet<_> = STORAGE_DOMAINS.iter().map(|domain| domain.id).collect();
    for domain in STORAGE_DOMAINS {
        for dependency in domain.dependencies {
            assert!(
                ids.contains(dependency),
                "{} references unknown dependency {}",
                domain.id,
                dependency
            );
        }
        if let Some(credential) = domain.credential_dependency {
            assert!(
                ids.contains(credential),
                "{} references unknown credential {}",
                domain.id,
                credential
            );
        }
    }
}

#[test]
fn registry_covers_every_required_scope_and_adapter_family() {
    for scope in [
        ScopeKind::Machine,
        ScopeKind::TenantUser,
        ScopeKind::Keyring,
        ScopeKind::Frontend,
        ScopeKind::External,
    ] {
        assert!(
            STORAGE_DOMAINS.iter().any(|domain| domain.scope == scope),
            "missing scope family: {scope:?}"
        );
    }
    for adapter in [
        AdapterKind::MachineRouting,
        AdapterKind::Sqlite,
        AdapterKind::Directory,
        AdapterKind::JsonFile,
        AdapterKind::Keyring,
        AdapterKind::FrontendStorage,
        AdapterKind::ExternalReference,
        AdapterKind::Composite,
    ] {
        assert!(
            STORAGE_DOMAINS
                .iter()
                .any(|domain| domain.adapter == adapter),
            "missing adapter family: {adapter:?}"
        );
    }
}

#[test]
fn keyring_domains_are_never_declared_rebuildable() {
    for domain in STORAGE_DOMAINS {
        if domain.adapter == AdapterKind::Keyring {
            assert!(
                !domain.rebuildable,
                "keyring domain cannot be rebuildable: {}",
                domain.id
            );
        }
    }
}

#[test]
fn json_snapshots_are_files_not_trees() {
    for domain in STORAGE_DOMAINS
        .iter()
        .filter(|domain| domain.adapter == AdapterKind::JsonFile)
    {
        assert_eq!(domain.snapshot, SnapshotStrategy::CopyFile, "{}", domain.id);
    }
}

#[test]
fn storage_governance_domains_are_registered() {
    let find = |id: &str| STORAGE_DOMAINS.iter().find(|domain| domain.id == id);
    for (id, location) in [
        ("machine.logs", "<config_dir>/logs"),
        ("machine.llm_captures", "<config_dir>/logs/llm-captures"),
        ("user.office_versions", "<user_root>/cache/office_versions"),
        ("user.office_xlsx_tmp", "<user_root>/cache/office_xlsx_tmp"),
        ("user.thread_backup", "<user_root>/user.db#thread_backup"),
        (
            "user.subagent_checkpoint",
            "<user_root>/user.db#subagent_checkpoint",
        ),
    ] {
        let domain = find(id).unwrap_or_else(|| panic!("{id} not registered"));
        assert_eq!(domain.location, location);
        assert!(domain.sensitive, "{id} holds conversation content or paths");
    }
    // 按表登记的域（`<user_root>/user.db#表名`）不是独立的 SQLite 文件：不进格式契约、不进数据找回的整库清单。
    // 前端域的 `src/platform/storage.ts#常量名` 里的 `#` 是代码符号锚点，不是 user.db 里的表，不在此列。
    let table_prefix = format!("{USER_ROOT_TOKEN}/{USER_DB_FILE}{TABLE_FRAGMENT}");
    for domain in STORAGE_DOMAINS
        .iter()
        .filter(|domain| domain.location.starts_with(&table_prefix))
    {
        assert_ne!(domain.adapter, AdapterKind::Sqlite, "{}", domain.id);
        assert!(domain.dependencies.contains(&"user.primary_db"));
    }
}

/// Skill 合集三张表（user.db v64）按表登记，随 `user.primary_db` 一起快照。
#[test]
fn skill_bundle_tables_are_registered() {
    use crate::storage::db::skill_ability_link::TABLE_SKILL_ABILITY_LINK;
    use crate::storage::db::skill_bundle::{TABLE_SKILL_BUNDLE, TABLE_SKILL_BUNDLE_MEMBER};
    for table in [
        TABLE_SKILL_BUNDLE,
        TABLE_SKILL_BUNDLE_MEMBER,
        TABLE_SKILL_ABILITY_LINK,
    ] {
        let id = format!("user.{table}");
        let domain = STORAGE_DOMAINS
            .iter()
            .find(|domain| domain.id == id)
            .unwrap_or_else(|| panic!("{id} not registered"));
        let location = format!("{USER_ROOT_TOKEN}/{USER_DB_FILE}{TABLE_FRAGMENT}{table}");
        assert_eq!(domain.location, location);
        assert_eq!(domain.adapter, AdapterKind::MachineRouting, "{id}");
        assert!(domain.dependencies.contains(&"user.primary_db"), "{id}");
    }
}

/// 对话定时两张表（user.db v65）按表登记：长期用户数据，敏感、不可重建，随 `user.primary_db` 一起快照。
#[test]
fn thread_schedule_tables_are_registered_as_durable() {
    use crate::storage::db::thread_schedule::{TABLE_THREAD_SCHEDULE, TABLE_THREAD_SCHEDULE_RUN};
    for table in [TABLE_THREAD_SCHEDULE, TABLE_THREAD_SCHEDULE_RUN] {
        let id = format!("user.{table}");
        let domain = STORAGE_DOMAINS
            .iter()
            .find(|domain| domain.id == id)
            .unwrap_or_else(|| panic!("{id} not registered"));
        let location = format!("{USER_ROOT_TOKEN}/{USER_DB_FILE}{TABLE_FRAGMENT}{table}");
        assert_eq!(domain.location, location);
        assert_eq!(domain.adapter, AdapterKind::MachineRouting, "{id}");
        assert!(!domain.rebuildable, "{id}");
        assert!(domain.sensitive, "{id}");
        assert!(domain.dependencies.contains(&"user.primary_db"), "{id}");
    }
}

/// 密钥变量分组两张表（user.db v66）按表登记：用户起的组名不可重建；只有名字没有值，不敏感。
#[test]
fn secret_env_group_tables_are_registered_as_durable() {
    use crate::storage::db::secret_env_group_schema::{
        TABLE_SECRET_ENV_GROUP, TABLE_SECRET_ENV_GROUP_MEMBER,
    };
    for table in [TABLE_SECRET_ENV_GROUP, TABLE_SECRET_ENV_GROUP_MEMBER] {
        let id = format!("user.{table}");
        let domain = STORAGE_DOMAINS
            .iter()
            .find(|domain| domain.id == id)
            .unwrap_or_else(|| panic!("{id} not registered"));
        let location = format!("{USER_ROOT_TOKEN}/{USER_DB_FILE}{TABLE_FRAGMENT}{table}");
        assert_eq!(domain.location, location);
        assert_eq!(domain.adapter, AdapterKind::MachineRouting, "{id}");
        assert!(!domain.rebuildable, "{id}");
        assert!(!domain.sensitive, "{id}");
        assert!(domain.dependencies.contains(&"user.primary_db"), "{id}");
    }
}

/// 功力包两张表（user.db v68）按表登记：用户整理的点名清单不可重建；只有能力名与说明，不敏感。
#[test]
fn power_pack_tables_are_registered_as_durable() {
    use crate::storage::db::power_pack_schema::{TABLE_POWER_PACK, TABLE_POWER_PACK_MEMBER};
    for table in [TABLE_POWER_PACK, TABLE_POWER_PACK_MEMBER] {
        let id = format!("user.{table}");
        let domain = STORAGE_DOMAINS
            .iter()
            .find(|domain| domain.id == id)
            .unwrap_or_else(|| panic!("{id} not registered"));
        let location = format!("{USER_ROOT_TOKEN}/{USER_DB_FILE}{TABLE_FRAGMENT}{table}");
        assert_eq!(domain.location, location);
        assert_eq!(domain.owner, "host.skills", "{id}");
        assert_eq!(domain.adapter, AdapterKind::MachineRouting, "{id}");
        assert_eq!(domain.lifecycle, Lifecycle::Active, "{id}");
        assert!(!domain.rebuildable, "{id}");
        assert!(!domain.sensitive, "{id}");
        assert!(domain.dependencies.contains(&"user.primary_db"), "{id}");
    }
}

/// 插件发起 Agent 的审计表（Q459，user.db v67）按表登记：归插件宿主，敏感、不可重建，随
/// `user.primary_db` 一起快照。
#[test]
fn plugin_agent_run_table_is_registered() {
    use crate::storage::db::plugin_agent_run_schema::TABLE_PLUGIN_AGENT_RUN;
    let id = format!("user.{TABLE_PLUGIN_AGENT_RUN}");
    let domain = STORAGE_DOMAINS
        .iter()
        .find(|domain| domain.id == id)
        .unwrap_or_else(|| panic!("{id} not registered"));
    let location =
        format!("{USER_ROOT_TOKEN}/{USER_DB_FILE}{TABLE_FRAGMENT}{TABLE_PLUGIN_AGENT_RUN}");
    assert_eq!(domain.location, location);
    assert_eq!(domain.owner, "host.plugins");
    assert_eq!(domain.adapter, AdapterKind::MachineRouting);
    assert_eq!(domain.lifecycle, Lifecycle::Active);
    assert!(!domain.rebuildable);
    assert!(domain.sensitive);
    assert!(domain.dependencies.contains(&"user.primary_db"));
}

/// 对话索引的行号映射表按表登记：可重建、不含正文，随 `user.primary_db` 一起快照。
#[test]
fn conversation_fts_key_table_is_registered_as_rebuildable() {
    use crate::storage::db::conversation_fts_key::TABLE_CONVERSATION_FTS_KEY;
    let id = format!("user.{TABLE_CONVERSATION_FTS_KEY}");
    let domain = STORAGE_DOMAINS
        .iter()
        .find(|domain| domain.id == id)
        .unwrap_or_else(|| panic!("{id} not registered"));
    let location =
        format!("{USER_ROOT_TOKEN}/{USER_DB_FILE}{TABLE_FRAGMENT}{TABLE_CONVERSATION_FTS_KEY}");
    assert_eq!(domain.location, location);
    assert_eq!(domain.adapter, AdapterKind::MachineRouting);
    assert!(domain.rebuildable);
    assert!(!domain.sensitive);
    assert!(domain.dependencies.contains(&"user.primary_db"));
}

/// Skill 运行快照缓存（Q-87）：可重建、敏感（含脚本源码）。Q-94 起在 user_root 之外的
/// `<local_app_dir>/ss/<account_key>`；升级前的位置登记为 Legacy 域，与宿主升级清理的旧根一致。
#[test]
fn skill_snapshot_cache_is_registered_as_rebuildable() {
    let find = |id: &str| {
        STORAGE_DOMAINS
            .iter()
            .find(|domain| domain.id == id)
            .unwrap_or_else(|| panic!("{id} not registered"))
    };
    let domain = find(crate::security::skill_script::snapshot_cache::SNAPSHOT_CACHE_DOMAIN_ID);
    let location = format!(
        "<local_app_dir>/{}/<account_key>",
        crate::storage::data_root::SKILL_SNAPSHOT_DIR
    );
    assert_eq!(domain.location, location);
    assert!(!domain.location.starts_with(USER_ROOT_TOKEN));
    assert_eq!(domain.lifecycle, Lifecycle::Active);
    let legacy = find("user.legacy_skill_snapshot_cache");
    let actual = crate::security::skill_script::snapshot_cache::legacy_cache_root(
        std::path::Path::new(USER_ROOT_TOKEN),
    );
    assert_eq!(legacy.location, actual.to_string_lossy().replace('\\', "/"));
    assert_eq!(legacy.lifecycle, Lifecycle::Legacy);
    for domain in [domain, legacy] {
        assert_eq!(domain.adapter, AdapterKind::Directory);
        assert!(domain.rebuildable);
        assert!(domain.sensitive);
    }
}

#[test]
fn core_domains_are_locked() {
    let ids: HashSet<_> = STORAGE_DOMAINS.iter().map(|domain| domain.id).collect();
    for required in [
        "machine.system_db",
        "user.primary_db",
        "user.ui_prefs_db",
        "user.conversations",
        "user.tasks",
        "keyring.auth_session",
        "frontend.dynamic_keys",
        "external.workspace_paths",
        "composite.browser_vault",
    ] {
        assert!(
            ids.contains(required),
            "required domain missing: {required}"
        );
    }
}
