//! `UserConfig` 的默认值、落盘往返与目录可用性用例（从 `user_config.rs` 拆出，控制源文件行数）。

use super::*;
use tempfile::tempdir;

#[test]
fn default_config_locks_invariants() {
    let user_root = tempdir().unwrap();
    let cfg = UserConfig::default_config(user_root.path());
    assert_eq!(cfg.access_scope, AccessScope::Restricted);
    assert!(!cfg.setup_completed);
    assert_eq!(cfg.output_retention_days, 30);
    assert_eq!(cfg.ai_runtime_budget_bytes, AI_RUNTIME_BUDGET_DEFAULT_BYTES);
    assert_eq!(
        cfg.plugin_blob_item_limit_bytes,
        PLUGIN_BLOB_ITEM_DEFAULT_BYTES
    );
    assert_eq!(
        cfg.plugin_blob_total_limit_bytes,
        PLUGIN_BLOB_TOTAL_DEFAULT_BYTES
    );
    assert_eq!(
        cfg.knowledge_base_path,
        UserConfig::default_kb_path(user_root.path())
    );
    assert!(cfg.plugin_data_path.is_none());
    assert!(cfg.legacy_product_allowlist.is_empty());
    assert!(cfg.allow_unsigned_plugins);
    assert!(cfg.prompt_overrides.is_empty());
    assert!(!cfg.plugin_studio_enabled);
    assert!(!cfg.channel_config.enabled);
}

#[test]
fn configured_external_kb_is_not_recreated_when_unavailable() {
    let root = tempdir().unwrap();
    let missing = root.path().join("offline-volume").join("knowledge");
    let mut cfg = UserConfig::default_config(root.path());
    cfg.knowledge_base_path = missing.clone();
    cfg.setup_completed = true;

    let error = cfg.ensure_directories(root.path()).unwrap_err();
    assert!(error.contains("KNOWLEDGE_BASE_UNAVAILABLE"));
    assert!(!missing.exists());
}

#[test]
fn configured_external_plugin_data_is_not_recreated_when_unavailable() {
    let root = tempdir().unwrap();
    let kb = root.path().join("knowledge");
    std::fs::create_dir_all(&kb).unwrap();
    let missing = root.path().join("offline-volume").join("plugin-data");
    let mut cfg = UserConfig::default_config(root.path());
    cfg.knowledge_base_path = kb;
    cfg.plugin_data_path = Some(missing.clone());
    cfg.setup_completed = true;

    let error = cfg.ensure_directories(root.path()).unwrap_err();
    assert!(error.contains("PLUGIN_DATA_UNAVAILABLE"));
    assert!(!missing.exists());
}

/// 旧配置（只有必填字段）必须能加载，其余字段回落到默认值。
#[test]
fn legacy_config_with_only_required_fields_loads_defaults() {
    let raw = r#"{
        "knowledge_base_path": "C:\\kb",
        "access_scope": "full",
        "setup_completed": true
    }"#;
    let cfg: UserConfig = serde_json::from_str(raw).expect("legacy config must parse");
    assert!(cfg.legacy_product_allowlist.is_empty());
    assert_eq!(
        cfg.plugin_blob_item_limit_bytes,
        PLUGIN_BLOB_ITEM_DEFAULT_BYTES
    );
    assert_eq!(
        cfg.plugin_blob_total_limit_bytes,
        PLUGIN_BLOB_TOTAL_DEFAULT_BYTES
    );
    assert!(cfg.allow_unsigned_plugins);
    assert!(cfg.prompt_overrides.is_empty());
    assert!(!cfg.plugin_studio_enabled);
    assert!(cfg.agent_reads_user_terminal_logs);
    assert!(!cfg.channel_config.enabled);
    assert!(cfg.resident_window_plugin_ids.is_empty());
    assert!(!cfg.window_autostart_migrated);
}

#[test]
fn clamp_plugin_blob_limits_enforces_range_and_total_gte_item() {
    assert_eq!(
        clamp_plugin_blob_limits(0, 0),
        (PLUGIN_BLOB_ITEM_MIN_BYTES, PLUGIN_BLOB_TOTAL_MIN_BYTES)
    );
    assert_eq!(
        clamp_plugin_blob_limits(u64::MAX, u64::MAX),
        (PLUGIN_BLOB_ITEM_MAX_BYTES, PLUGIN_BLOB_TOTAL_MAX_BYTES)
    );
    assert_eq!(
        clamp_plugin_blob_limits(256 * 1024 * 1024, 64 * 1024 * 1024),
        (PLUGIN_BLOB_ITEM_MAX_BYTES, PLUGIN_BLOB_ITEM_MAX_BYTES)
    );
}

/// 0.4.5 P0：默认知识库按账号落在 `<user_root>/KnowledgeBase`，不再是整机共享的
/// `~/StablEdge/KnowledgeBase`。
#[test]
fn default_kb_path_lands_under_account_user_root() {
    let user_root = tempdir().unwrap();
    let kb = UserConfig::default_kb_path(user_root.path());
    assert_eq!(
        kb,
        user_root
            .path()
            .join(crate::storage::db::constants::KNOWLEDGE_BASE_DIR)
    );
    assert!(!crate::storage::paths_ext::is_current_legacy_shared_kb_path(&kb));
}

#[test]
fn save_then_load_round_trips_all_fields() {
    let tmp = tempdir().expect("tempdir");
    let user_root = tmp.path();

    let mut cfg = UserConfig::default_config(user_root);
    cfg.access_scope = AccessScope::Full;
    cfg.setup_completed = true;
    cfg.output_retention_days = 7;
    cfg.knowledge_base_path = user_root.join("kb-custom");
    cfg.workspace_paths = vec![user_root.join("ws1"), user_root.join("ws2")];
    cfg.allow_unsigned_plugins = false;
    cfg.prompt_overrides = vec![PromptOverride {
        schema_version: PROMPT_SCHEMA_VERSION,
        pipeline: crate::prompt::generated_contract::PromptPipeline::Agent,
        slot: crate::prompt::generated_contract::PromptSlot::Role,
        content: "Act as a release engineer.".to_string(),
        enabled: true,
        updated_at: 42,
    }];
    cfg.plugin_studio_enabled = true;
    cfg.agent_reads_user_terminal_logs = false;
    cfg.plugin_blob_item_limit_bytes = 32 * 1024 * 1024;
    cfg.plugin_blob_total_limit_bytes = 256 * 1024 * 1024;
    cfg.resident_window_plugin_ids = vec!["example.float".to_string()];
    cfg.window_autostart_migrated = true;

    cfg.save(user_root).expect("save ok");
    let loaded = UserConfig::load(user_root);

    assert_eq!(loaded.access_scope, AccessScope::Full);
    assert!(loaded.setup_completed);
    assert_eq!(loaded.output_retention_days, 7);
    assert_eq!(loaded.knowledge_base_path, cfg.knowledge_base_path);
    assert_eq!(loaded.workspace_paths, cfg.workspace_paths);
    assert!(!loaded.allow_unsigned_plugins);
    assert_eq!(loaded.prompt_overrides, cfg.prompt_overrides);
    assert!(loaded.plugin_studio_enabled);
    assert!(!loaded.agent_reads_user_terminal_logs);
    assert_eq!(loaded.plugin_blob_item_limit_bytes, 32 * 1024 * 1024);
    assert_eq!(loaded.plugin_blob_total_limit_bytes, 256 * 1024 * 1024);
    assert_eq!(loaded.resident_window_plugin_ids, ["example.float"]);
    assert!(loaded.window_autostart_migrated);
}

/// 0.4.6 起持久白名单不生效：带旧字段的配置照常加载，旧值只计数不保留，
/// 重存后库里不再有这个字段。
#[test]
fn legacy_product_allowlist_is_dropped_on_load_and_not_saved_back() {
    let tmp = tempdir().expect("tempdir");
    let user_root = tmp.path();
    let mut raw = serde_json::to_value(UserConfig::default_config(user_root)).unwrap();
    assert!(raw.get("product_allowlist").is_none(), "新版不写出这个字段");
    raw["product_allowlist"] = serde_json::json!([user_root.join("dev-repo")]);
    raw["output_retention_days"] = serde_json::json!(7);
    open_user_db(user_root)
        .unwrap()
        .execute(
            "INSERT INTO user_config (id, config_json, updated_at) VALUES (1, ?1, '1')",
            [raw.to_string()],
        )
        .unwrap();

    let loaded = UserConfig::load_strict(user_root).expect("带旧字段的配置必须能加载");
    assert!(loaded.legacy_product_allowlist.is_empty());
    assert_eq!(loaded.output_retention_days, 7);

    loaded.save(user_root).unwrap();
    let stored: String = open_user_db(user_root)
        .unwrap()
        .query_row(
            "SELECT config_json FROM user_config WHERE id = 1",
            [],
            |row| row.get(0),
        )
        .unwrap();
    let stored: serde_json::Value = serde_json::from_str(&stored).unwrap();
    assert!(stored.get("product_allowlist").is_none(), "{stored}");
}

#[test]
fn load_returns_default_when_preferences_file_missing() {
    let tmp = tempdir().expect("tempdir");
    let cfg = UserConfig::load(tmp.path());
    let expected = UserConfig::default_config(tmp.path());

    assert_eq!(cfg.knowledge_base_path, expected.knowledge_base_path);
    assert_eq!(cfg.access_scope, expected.access_scope);
    assert_eq!(cfg.setup_completed, expected.setup_completed);
    assert_eq!(cfg.output_retention_days, expected.output_retention_days);
    // No file should be auto-created by `load`.
    assert!(!UserConfig::preferences_file(tmp.path()).exists());
}

#[test]
fn load_returns_default_when_preferences_file_is_corrupt_json() {
    let tmp = tempdir().expect("tempdir");
    let user_root = tmp.path();
    std::fs::write(
        UserConfig::preferences_file(user_root),
        "{ this is not valid json",
    )
    .expect("write corrupt");

    let cfg = UserConfig::load(user_root);
    // Falls back silently to defaults — the corruption is preserved on disk
    // (caller decides whether to overwrite via `save`).
    assert_eq!(cfg.access_scope, AccessScope::Restricted);
    assert_eq!(cfg.output_retention_days, 30);
}

#[test]
fn strict_load_rejects_a_user_database_from_a_newer_writer() {
    let tmp = tempdir().expect("tempdir");
    let conn = open_user_db(tmp.path()).unwrap();
    conn.execute(
        "UPDATE app_meta SET value = ?1 WHERE key = 'schema_version'",
        [format!(
            "{}",
            crate::storage::db::user_schema::USER_SCHEMA_VERSION + 1
        )],
    )
    .unwrap();
    drop(conn);

    let error = UserConfig::load_strict(tmp.path()).unwrap_err();

    assert!(error.contains("newer than supported"));
}

#[test]
fn load_imports_legacy_preferences_json_to_user_db() {
    let tmp = tempdir().expect("tempdir");
    let user_root = tmp.path();
    let mut legacy = UserConfig::default_config(user_root);
    legacy.setup_completed = true;
    legacy.output_retention_days = 9;
    legacy.knowledge_base_path = user_root.join("kb-imported");
    std::fs::write(
        UserConfig::preferences_file(user_root),
        serde_json::to_string_pretty(&legacy).unwrap(),
    )
    .unwrap();

    let loaded = UserConfig::load(user_root);
    assert!(loaded.setup_completed);
    assert_eq!(loaded.output_retention_days, 9);

    std::fs::remove_file(UserConfig::preferences_file(user_root)).unwrap();
    let loaded_from_db = UserConfig::load(user_root);
    assert!(loaded_from_db.setup_completed);
    assert_eq!(loaded_from_db.output_retention_days, 9);
}

#[test]
fn save_creates_user_root_if_missing() {
    let tmp = tempdir().expect("tempdir");
    let nested = tmp.path().join("not").join("yet").join("created");
    assert!(!nested.exists());

    let cfg = UserConfig::default_config(&nested);
    cfg.save(&nested).expect("save creates parents");
    assert!(nested.join(crate::storage::db::USER_DB_FILE).exists());
    let loaded = UserConfig::load(&nested);
    assert_eq!(loaded.output_retention_days, cfg.output_retention_days);
}

#[test]
fn ensure_directories_does_not_create_an_unavailable_custom_path() {
    let tmp = tempdir().expect("tempdir");
    let kb = tmp.path().join("kb-target");
    let mut cfg = UserConfig::default_config(tmp.path());
    cfg.knowledge_base_path = kb.clone();

    assert!(cfg
        .ensure_directories(tmp.path())
        .unwrap_err()
        .contains("KNOWLEDGE_BASE_UNAVAILABLE"));
    assert!(!kb.exists());
}

#[test]
fn access_scope_serializes_in_snake_case() {
    let restricted = serde_json::to_string(&AccessScope::Restricted).expect("ser");
    let full = serde_json::to_string(&AccessScope::Full).expect("ser");
    assert_eq!(restricted, "\"restricted\"");
    assert_eq!(full, "\"full\"");
}
