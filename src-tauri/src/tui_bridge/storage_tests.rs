use std::cmp::Ordering;
use std::time::{Duration, Instant};

use serde_json::json;

use super::*;
use crate::commands::changelog_core::ChangelogEntry;
use crate::commands::file_manager::agent_output_core::CleanupPlan;
use crate::commands::storage::admin_core::migrate::MigratePlan;
use crate::commands::storage::admin_core::MigrateKind;
use crate::git_worktree::sandbox::ShadowOrphans;
use crate::settings_core::user_config::{InvalidReason, UserConfigPatchError};
use crate::tui_bridge::protocol_settings_write::codes as settings_codes;

fn plan(kind: MigrateKind, from: &str) -> MigratePlan {
    MigratePlan {
        kind: kind.as_str(),
        from: from.to_owned(),
        to: "/new/dir".to_owned(),
        unchanged: false,
        source_bytes: 1,
        source_files: 1,
        running_thread_ids: Vec::new(),
        plugins_to_restart: vec!["p1".to_owned()],
        old_dir_after: "delete",
    }
}

fn entry(version: &str) -> ChangelogEntry {
    ChangelogEntry {
        version: version.to_owned(),
        updated_at: 1,
        body: format!("# {version}"),
    }
}

#[test]
fn handles_every_method_and_nothing_else() {
    for method in [
        "storage.usage",
        "storage.locations.get",
        "storage.locations.migrate.preview",
        "storage.locations.migrate",
        "storage.cleanup.preview",
        "storage.cleanup.run",
        "storage.budget.set",
        "changelog.list",
        "changelog.get",
    ] {
        assert!(handles(method), "{method}");
    }
    assert!(!handles("settings.storage.set"));
    assert!(!handles("storage.other"));
}

#[test]
fn capability_literals_match_the_client() {
    // tui `protocol/host_info.rs` 逐字照抄。
    assert_eq!(
        capabilities(),
        [
            "storage.usage",
            "storage.locations",
            "storage.cleanup",
            "changelog"
        ]
    );
}

#[test]
fn plugin_data_needs_the_old_dir_name_and_kb_does_not() {
    assert_eq!(
        migrate::confirm_text_for(MigrateKind::PluginData, "/data/plugindata"),
        Some("plugindata".to_owned())
    );
    assert_eq!(
        migrate::confirm_text_for(MigrateKind::PluginData, "/"),
        Some("/".to_owned())
    );
    assert_eq!(
        migrate::confirm_text_for(MigrateKind::KnowledgeBase, "/kb"),
        None
    );
}

#[test]
fn confirm_text_is_trimmed_and_exact() {
    assert!(check_confirm_text(&json!({ "confirm_text": " plugindata " }), "plugindata").is_ok());
    let error = check_confirm_text(&json!({ "confirm_text": "PluginData" }), "plugindata")
        .expect_err("case differs");
    assert_eq!(error.code, "TUI_BRIDGE_CONFIRM_TEXT_MISMATCH");
    assert_eq!(
        error.detail.message_key.as_deref(),
        Some(text_keys::CONFIRM_TEXT_MISMATCH)
    );
    assert!(check_confirm_text(&json!({}), "x").is_err());
}

#[test]
fn confirm_card_carries_summary_and_text() {
    let card = confirm_card(
        text_keys::CLEANUP_ORPHANS_CONFIRM,
        &[("count", "2")],
        "summary",
        json!({ "count": 2 }),
        Some("2"),
    );
    assert_eq!(card.code, "TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED");
    assert_eq!(card.detail.extra["summary"], json!({ "count": 2 }));
    assert_eq!(card.detail.extra["confirm_text"], json!("2"));
    assert!(!confirmed(&json!({ "confirm": "true" })));
    assert!(confirmed(&json!({ "confirm": true })));
}

#[test]
fn migrate_codes_get_message_keys_and_details() {
    let error = crate::commands::error::SerializableError::retryable(
        migrate_codes::STORAGE_MIGRATE_BUSY,
        "busy",
    )
    .with_details(crate::commands::error::SerializableErrorDetails {
        running_thread_ids: Some(vec!["t1".to_owned(), "t2".to_owned()]),
        ..Default::default()
    });
    let bridged = service_error(error);
    assert_eq!(bridged.code, migrate_codes::STORAGE_MIGRATE_BUSY);
    assert_eq!(
        bridged.detail.message_key.as_deref(),
        Some(text_keys::MIGRATE_BUSY)
    );
    assert!(bridged
        .detail
        .params
        .contains(&("count".to_owned(), "2".to_owned())));
    assert_eq!(
        bridged.detail.extra["details"]["runningThreadIds"],
        json!(["t1", "t2"])
    );
    let other = service_error(crate::commands::error::SerializableError::new(
        "STORAGE_OP_FAILED",
        "boom",
    ));
    assert_eq!(other.code, "STORAGE_OP_FAILED");
    assert_eq!(other.message, "boom");
    assert!(other.detail.message_key.is_none());
}

#[test]
fn migrate_previews_expire_are_bounded_and_keep_the_plan() {
    let id = migrate::remember_at(
        MigrateKind::PluginData,
        plan(MigrateKind::PluginData, "/old/plugindata"),
        Instant::now(),
    );
    let recalled = migrate::recall(&id).expect("fresh preview");
    assert_eq!(recalled.kind, MigrateKind::PluginData);
    assert_eq!(recalled.plan.from, "/old/plugindata");
    assert_eq!(
        migrate::recall("missing").expect_err("unknown").code,
        "TUI_BRIDGE_MANAGE_STALE"
    );
    if let Some(old) = Instant::now().checked_sub(migrate::PREVIEW_TTL + Duration::from_secs(1)) {
        let expired = migrate::remember_at(
            MigrateKind::KnowledgeBase,
            plan(MigrateKind::KnowledgeBase, "/kb"),
            old,
        );
        assert!(migrate::recall(&expired).is_err());
    }
    let first = migrate::remember_at(
        MigrateKind::KnowledgeBase,
        plan(MigrateKind::KnowledgeBase, "/kb"),
        Instant::now(),
    );
    for _ in 0..migrate::MAX_PREVIEWS {
        migrate::remember_at(
            MigrateKind::KnowledgeBase,
            plan(MigrateKind::KnowledgeBase, "/kb"),
            Instant::now(),
        );
    }
    assert!(migrate::recall(&first).is_err(), "oldest preview evicted");
}

#[test]
fn cleanup_kinds_default_to_all_and_reject_unknown() {
    assert_eq!(
        cleanup::requested_kinds(&json!({})).unwrap(),
        vec!["outputs", "shadow_orphans"]
    );
    assert_eq!(
        cleanup::requested_kinds(&json!({ "kinds": ["shadow_orphans"] })).unwrap(),
        vec!["shadow_orphans"]
    );
    assert!(cleanup::requested_kinds(&json!({ "kinds": [] })).is_err());
    assert!(cleanup::requested_kinds(&json!({ "kinds": ["cache"] })).is_err());
    assert!(cleanup::requested_kinds(&json!({ "kinds": "outputs" })).is_err());
}

#[test]
fn cleanup_views_carry_the_text_to_copy() {
    let plan = CleanupPlan {
        retention_days: 7,
        cutoff_date: "2026-11-23".to_owned(),
        dirs: 3,
        ..CleanupPlan::default()
    };
    let view = cleanup::outputs_view(&plan);
    assert_eq!(view["confirm_text"], json!("2026-11-23"));
    assert_eq!(view["dirs"], json!(3));
    let orphans = ShadowOrphans {
        failed_count: 0,
        failed_bytes: 5,
        gone_count: 0,
        gone_bytes: 7,
        items: Vec::new(),
    };
    let view = cleanup::orphans_view(&orphans);
    assert_eq!(view["count"], json!(0));
    assert_eq!(view["total_bytes"], json!(12));
    assert_eq!(view["confirm_text"], json!("0"));
}

#[test]
fn patch_errors_map_to_the_settings_codes() {
    let out = cleanup::patch_error(UserConfigPatchError::OutOfRange {
        field: "output_retention_days",
        min: 1,
        max: 365,
    });
    assert_eq!(out.code, settings_codes::SETTINGS_OUT_OF_RANGE);
    assert_eq!(out.detail.extra["field"], json!("output_retention_days"));
    assert_eq!(out.detail.extra["min"], json!(1));
    assert_eq!(out.detail.extra["max"], json!(365));
    let invalid = cleanup::patch_error(UserConfigPatchError::Invalid {
        field: "ai_runtime_budget_bytes",
        reason: InvalidReason::BlobTotalBelowItem,
    });
    assert_eq!(invalid.code, settings_codes::SETTINGS_INVALID);
    assert_eq!(
        invalid.detail.extra["field"],
        json!("ai_runtime_budget_bytes")
    );
    let failed = cleanup::patch_error(UserConfigPatchError::Storage {
        step: "save",
        detail: "disk full".to_owned(),
    });
    assert_eq!(failed.code, settings_codes::SETTINGS_WRITE_FAILED);
    assert!(!failed.message.contains("disk full"));
}

#[test]
fn changelog_sorts_newest_first_and_picks() {
    let mut versions = vec!["0.3.3-beta", "0.10.0", "notes", "0.9.1", "0.3.3", "draft"];
    versions.sort_by(|a, b| changelog::newest_first(a, b));
    assert_eq!(
        versions,
        vec!["0.10.0", "0.9.1", "0.3.3", "0.3.3-beta", "notes", "draft"]
    );
    assert_eq!(changelog::newest_first("1.0.0", "1.0.0"), Ordering::Equal);
    let entries = vec![entry("0.5.0"), entry("0.4.0")];
    assert_eq!(
        changelog::pick(entries.clone(), None).map(|e| e.version),
        Some("0.5.0".to_owned())
    );
    assert_eq!(
        changelog::pick(entries.clone(), Some("0.4.0")).map(|e| e.body),
        Some("# 0.4.0".to_owned())
    );
    assert!(changelog::pick(entries, Some("9.9.9")).is_none());
    assert!(changelog::pick(Vec::new(), None).is_none());
}
