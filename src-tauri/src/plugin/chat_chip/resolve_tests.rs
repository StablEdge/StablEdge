use serde_json::json;

use super::resolve::{chip_decl, chip_files, is_verified, publisher, resolved_chip};
use super::view::{PluginChatChipOpenView, PluginChatChipOverrides};
use crate::plugin::manifest::{PluginChatChipContribution, PluginChatChipOpenKind};
use crate::plugin::registry::PluginRecord;
use crate::plugin::trust::{TRUST_BUILTIN, TRUST_OFFICIAL, TRUST_USER_APPROVED_UNSIGNED};

pub(crate) const PLUGIN_ID: &str = "com.example.chips";
pub(crate) const VERSION: &str = "1.0.0";
pub(crate) const ICON: &str = "payload/resources/chips/report.svg";
pub(crate) const FILE: &str = "payload/resources/chips/sample.png";

pub(crate) fn chip_manifest_json() -> serde_json::Value {
    json!({
        "schema_version": 3,
        "plugin_id": PLUGIN_ID,
        "name": "chips",
        "display_name": "Chips",
        "version": VERSION,
        "minimum_app_version": "0.4.6",
        "i18n": {
            "default_locale": "en-US",
            "languages": [
                {"locale": "en-US", "label": "English", "display_name": "Chips"},
                {
                    "locale": "zh-CN",
                    "label": "简体中文",
                    "display_name": "包裹演示",
                    "chat_chips": {"weekly-report": {"title": "周报模板"}}
                }
            ]
        },
        "contributions": {
            "workspaces": [{
                "id": "main",
                "title": "Main",
                "entrypoint": "payload/ui/index.html",
                "bridge_version": "2.0",
                "allowed_placements": ["replace_editor"],
                "default_placement": "replace_editor"
            }],
            "chat_chips": [
                {
                    "id": "weekly-report",
                    "title": "Weekly report",
                    "description": "Outline and a sample",
                    "icon": ICON,
                    "content": {"text": "Write this week's report", "files": [FILE]},
                    "open": {"kind": "workspace", "id": "main"}
                },
                {"id": "plain", "title": "Plain"}
            ]
        },
        "workers": [],
        "requested_permissions": [],
        "required_services": [],
        "platforms": ["windows-x86_64"],
        "files": {ICON: "a".repeat(64), FILE: "b".repeat(64), "payload/ui/index.html": "c".repeat(64)},
        "publisher": "  Example Studio  ",
        "signature": "sig"
    })
}

pub(crate) fn chip_record(manifest: serde_json::Value, trust_level: &str) -> PluginRecord {
    PluginRecord {
        plugin_id: PLUGIN_ID.into(),
        version: VERSION.into(),
        source: "package".into(),
        status: "enabled".into(),
        manifest: serde_json::from_value(manifest).expect("manifest"),
        permissions: Vec::new(),
        granted_permissions: Vec::new(),
        workspace_permissions: Vec::new(),
        host_permissions: Vec::new(),
        installed_at: 1_700_000_000,
        updated_at: 0,
        trust_level: trust_level.to_owned(),
        installed_by: None,
    }
}

fn chip<'a>(record: &'a PluginRecord, id: &str) -> &'a PluginChatChipContribution {
    record
        .manifest
        .contributions
        .as_ref()
        .and_then(|contributions| contributions.chat_chip(id))
        .expect("declared chip")
}

#[test]
fn verified_means_official_or_builtin() {
    let manifest = chip_manifest_json();
    assert!(is_verified(&chip_record(manifest.clone(), TRUST_OFFICIAL)));
    assert!(is_verified(&chip_record(manifest.clone(), TRUST_BUILTIN)));
    assert!(!is_verified(&chip_record(
        manifest,
        TRUST_USER_APPROVED_UNSIGNED
    )));
}

#[test]
fn publisher_is_trimmed_and_blank_is_null() {
    let record = chip_record(chip_manifest_json(), TRUST_OFFICIAL);
    assert_eq!(
        publisher(&record.manifest).as_deref(),
        Some("Example Studio")
    );
    let mut blank = chip_manifest_json();
    blank["publisher"] = json!("   ");
    let record = chip_record(blank, TRUST_OFFICIAL);
    assert_eq!(publisher(&record.manifest), None);
}

#[test]
fn decl_localizes_title_and_falls_back_to_manifest_text() {
    let record = chip_record(chip_manifest_json(), TRUST_OFFICIAL);
    let weekly = chip(&record, "weekly-report");
    let decl = chip_decl(&record, "zh-CN", weekly, None);
    assert_eq!(decl.plugin_name, "包裹演示");
    assert_eq!(decl.chip_id, "weekly-report");
    assert_eq!(decl.title, "周报模板");
    assert_eq!(decl.description.as_deref(), Some("Outline and a sample"));
    assert_eq!(decl.publisher.as_deref(), Some("Example Studio"));
    assert_eq!(
        decl.open,
        PluginChatChipOpenView {
            kind: PluginChatChipOpenKind::Workspace,
            id: Some("main".into()),
        }
    );
    let english = chip_decl(&record, "en-US", weekly, Some("data:x".into()));
    assert_eq!(english.title, "Weekly report");
    assert_eq!(english.icon_data_url.as_deref(), Some("data:x"));
    let plain = chip_decl(&record, "en-US", chip(&record, "plain"), None);
    assert_eq!(plain.open.kind, PluginChatChipOpenKind::None);
    assert_eq!(plain.open.id, None);
}

#[test]
fn overrides_replace_label_text_and_files() {
    let record = chip_record(chip_manifest_json(), TRUST_USER_APPROVED_UNSIGNED);
    let weekly = chip(&record, "weekly-report");
    let defaults = PluginChatChipOverrides::default();
    assert_eq!(chip_files(weekly, &defaults), [FILE.to_owned()]);
    let resolved = resolved_chip(&record, "zh-CN", weekly, &defaults, None, Vec::new());
    assert_eq!(resolved.label, "周报模板");
    assert_eq!(resolved.text.as_deref(), Some("Write this week's report"));
    assert_eq!(resolved.reference, None);
    assert!(!resolved.verified);

    let overrides = PluginChatChipOverrides {
        label: Some("第 47 周".into()),
        reference: Some("week-47".into()),
        text: Some("override".into()),
        files: Some(Vec::new()),
    };
    assert!(chip_files(weekly, &overrides).is_empty());
    let resolved = resolved_chip(&record, "zh-CN", weekly, &overrides, None, Vec::new());
    assert_eq!(resolved.label, "第 47 周");
    assert_eq!(resolved.title, "周报模板");
    assert_eq!(resolved.reference.as_deref(), Some("week-47"));
    assert_eq!(resolved.text.as_deref(), Some("override"));
    let wire = serde_json::to_value(&resolved).unwrap();
    assert_eq!(wire["ref"], json!("week-47"));
    assert_eq!(wire["chipId"], json!("weekly-report"));
    assert_eq!(wire["open"], json!({"kind": "workspace", "id": "main"}));
    assert_eq!(wire["publisher"], json!("Example Studio"));
}
