//! `/storage`、`/changelog`：字面值钉死、能力位、待确认的执行请求、参数解析与显示用的小函数。

use super::app::{date_label, version_arg};
use super::*;
use crate::protocol::storage::{codes, old_dir_after};

fn host(capabilities: Value) -> HostInfo {
    HostInfo::parse(&json!({"host": {"capabilities": capabilities}}))
}

#[test]
fn wire_literals_match_the_host() {
    assert_eq!(methods::STORAGE_USAGE, "storage.usage");
    assert_eq!(methods::STORAGE_LOCATIONS_GET, "storage.locations.get");
    assert_eq!(
        methods::STORAGE_LOCATIONS_MIGRATE_PREVIEW,
        "storage.locations.migrate.preview"
    );
    assert_eq!(
        methods::STORAGE_LOCATIONS_MIGRATE,
        "storage.locations.migrate"
    );
    assert_eq!(methods::STORAGE_CLEANUP_PREVIEW, "storage.cleanup.preview");
    assert_eq!(methods::STORAGE_CLEANUP_RUN, "storage.cleanup.run");
    assert_eq!(methods::STORAGE_BUDGET_SET, "storage.budget.set");
    assert_eq!(methods::CHANGELOG_LIST, "changelog.list");
    assert_eq!(methods::CHANGELOG_GET, "changelog.get");
    assert_eq!(
        (STORAGE_USAGE, STORAGE_LOCATIONS, STORAGE_CLEANUP, CHANGELOG),
        (
            "storage.usage",
            "storage.locations",
            "storage.cleanup",
            "changelog"
        )
    );
    assert_eq!(
        (migrate_kinds::KNOWLEDGE_BASE, migrate_kinds::PLUGIN_DATA),
        ("knowledge_base", "plugin_data")
    );
    assert_eq!(
        (cleanup_kinds::OUTPUTS, cleanup_kinds::SHADOW_ORPHANS),
        ("outputs", "shadow_orphans")
    );
    assert_eq!(
        (old_dir_after::BACKUP, old_dir_after::DELETE),
        ("backup", "delete")
    );
    assert_eq!(
        (params::PREVIEW_ID, params::CONFIRM, params::CONFIRM_TEXT),
        ("preview_id", "confirm", "confirm_text")
    );
    assert_eq!(
        (
            params::OUTPUT_RETENTION_DAYS,
            params::AI_RUNTIME_BUDGET_BYTES
        ),
        ("output_retention_days", "ai_runtime_budget_bytes")
    );
    assert_eq!(codes::MANAGE_STALE, "TUI_BRIDGE_MANAGE_STALE");
}

/// 能力位与待确认状态都是进程级静态量：放在同一个测试里按顺序验，免得并行的测试互相改。
#[test]
fn commands_follow_the_host_capabilities_and_reset_pending() {
    set_pending(Some(Pending::Cleanup {
        kind: cleanup_kinds::OUTPUTS,
        confirm_text: "2025-01-01".to_owned(),
    }));
    publish_available(&host(json!([STORAGE_CLEANUP])));
    assert_eq!(pending(), None, "换了宿主，待确认的作废");
    assert_eq!(command_visible(STORAGE_COMMAND), Some(true));
    assert_eq!(command_visible(CHANGELOG_COMMAND), Some(false));
    assert!(sub_available(subs::CLEANUP) && sub_available(subs::BUDGET));
    assert!(!sub_available(subs::USAGE), "占用另要 storage.usage");
    assert!(!sub_available(subs::MIGRATE), "迁移另要 storage.locations");
    assert!(sub_available(subs::CONFIRM), "确认不单独看能力");
    publish_available(&host(json!([CHANGELOG])));
    assert_eq!(command_visible(STORAGE_COMMAND), Some(false));
    assert_eq!(command_visible(CHANGELOG_COMMAND), Some(true));
    publish_available(&HostInfo::parse(&json!({})));
    assert_eq!(
        command_visible(STORAGE_COMMAND),
        Some(false),
        "不报清单的老宿主没有"
    );
    assert_eq!(command_visible("help"), None, "别的命令不归这里管");

    let migrate = Pending::Migrate {
        preview_id: "p1".to_owned(),
        confirm_text: Some("plugin-data".to_owned()),
    };
    set_pending(Some(migrate.clone()));
    assert_eq!(pending(), Some(migrate));
    set_pending(None);
    assert_eq!(pending(), None);
}

#[test]
fn group_registers_both_commands_and_their_aliases() {
    let names: Vec<&str> = GROUP.commands.iter().map(|c| c.name).collect();
    assert_eq!(names, [STORAGE_COMMAND, CHANGELOG_COMMAND]);
    assert_eq!(
        GROUP.aliases,
        [
            (STORAGE_COMMAND, STORAGE_ALIAS_KEY),
            (CHANGELOG_COMMAND, CHANGELOG_ALIAS_KEY)
        ]
    );
    assert_eq!(STORAGE_ALIAS_KEY, "tui:storage.command.alias");
    assert_eq!(CHANGELOG_ALIAS_KEY, "tui:changelog.command.alias");
}

#[test]
fn migrate_request_carries_the_preview_and_typed_text() {
    let pending = Pending::Migrate {
        preview_id: "p1".to_owned(),
        confirm_text: Some("plugin-data".to_owned()),
    };
    assert_eq!(pending.confirm_text(), Some("plugin-data"));
    let (method, body) = pending.request(Some("plugin-data"));
    assert_eq!(method, methods::STORAGE_LOCATIONS_MIGRATE);
    assert_eq!(
        body,
        json!({ "preview_id": "p1", "confirm": true, "confirm_text": "plugin-data" })
    );
    let kb = Pending::Migrate {
        preview_id: "p2".to_owned(),
        confirm_text: None,
    };
    assert_eq!(
        kb.confirm_text(),
        None,
        "知识库迁移只改名留备份，确认一次即可"
    );
    let (_, body) = kb.request(None);
    assert_eq!(body, json!({ "preview_id": "p2", "confirm": true }));
}

#[test]
fn cleanup_request_carries_the_kind_and_typed_text() {
    let pending = Pending::Cleanup {
        kind: cleanup_kinds::SHADOW_ORPHANS,
        confirm_text: "3".to_owned(),
    };
    assert_eq!(pending.confirm_text(), Some("3"));
    let (method, body) = pending.request(Some("3"));
    assert_eq!(method, methods::STORAGE_CLEANUP_RUN);
    assert_eq!(
        body,
        json!({ "kind": "shadow_orphans", "confirm": true, "confirm_text": "3" })
    );
}

#[test]
fn kind_words_map_to_wire_values() {
    assert_eq!(migrate_kind("kb"), Some(migrate_kinds::KNOWLEDGE_BASE));
    assert_eq!(migrate_kind("KB"), Some(migrate_kinds::KNOWLEDGE_BASE));
    assert_eq!(migrate_kind("plugins"), Some(migrate_kinds::PLUGIN_DATA));
    assert_eq!(
        migrate_kind("plugin_data"),
        Some(migrate_kinds::PLUGIN_DATA)
    );
    assert_eq!(migrate_kind("conversations"), None, "对话目录不能在这里迁");
    assert_eq!(cleanup_kind("outputs"), Some(cleanup_kinds::OUTPUTS));
    assert_eq!(cleanup_kind("orphans"), Some(cleanup_kinds::SHADOW_ORPHANS));
    assert_eq!(
        cleanup_kind("shadow_orphans"),
        Some(cleanup_kinds::SHADOW_ORPHANS)
    );
    assert_eq!(cleanup_kind("cache"), None);
}

#[test]
fn sizes_parse_with_binary_units_and_default_to_gb() {
    assert_eq!(parse_size("20"), Some(20 * GIB));
    assert_eq!(parse_size("20GB"), Some(20 * GIB));
    assert_eq!(parse_size("20 gb"), Some(20 * GIB));
    assert_eq!(parse_size("1.5g"), Some(GIB * 3 / 2));
    assert_eq!(parse_size("512MB"), Some(512 * MIB));
    assert_eq!(parse_size("512MiB"), Some(512 * MIB));
    assert_eq!(parse_size("1TB"), Some(TIB));
    assert_eq!(parse_size("100b"), Some(100));
    assert_eq!(parse_size("abc"), None);
    assert_eq!(parse_size("10PB"), None);
    assert_eq!(parse_size(""), None);
    assert_eq!(parse_size("-1GB"), None, "负数认不出");
}

#[test]
fn days_are_plain_integers() {
    assert_eq!(parse_days("30"), Some(30));
    assert_eq!(parse_days(" 7 "), Some(7));
    assert_eq!(parse_days("7d"), None);
    assert_eq!(parse_days("-1"), None);
}

#[test]
fn byte_labels_reach_terabytes() {
    assert_eq!(bytes_label(512), "512 B");
    assert_eq!(bytes_label(1536), "1.5 KB");
    assert_eq!(bytes_label(3 * MIB), "3.0 MB");
    assert_eq!(bytes_label(GIB * 5 / 2), "2.5 GB");
    assert_eq!(bytes_label(2 * TIB), "2.0 TB");
    assert_eq!(bytes_label(u64::MAX), "16777215.9 TB");
}

#[test]
fn changelog_helpers() {
    assert_eq!(version_arg("v1.2.3"), "1.2.3");
    assert_eq!(version_arg("1.2.3"), "1.2.3");
    assert_eq!(date_label(0), "", "读不到修改时间时不显示日期");
    assert_eq!(date_label(86_400 * 365).len(), "1971-01-01".len());
}
