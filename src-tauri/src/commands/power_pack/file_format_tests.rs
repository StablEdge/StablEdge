//! 导出文件互转：导出再导入得到同一份清单、来源提示带过去、私有标记不写不读（0.4.5）、
//! 格式不对 / 超限 / 内容非法都拒绝。

use super::*;
use crate::storage::db::power_pack::PACK_SOURCE_USER;

const HINT: &str = r#"{"source":"marketplace"}"#;

fn sample() -> PowerPack {
    PowerPack {
        pack_id: "pack-1".to_string(),
        name: "写周报".to_string(),
        icon: Some("📝".to_string()),
        description: "周五用".to_string(),
        version: 3,
        source: PACK_SOURCE_USER.to_string(),
        source_ref: None,
        is_private: true,
        pinned: true,
        created_at: 10,
        updated_at: 20,
        members: vec![
            PowerPackMember {
                kind: "skill".to_string(),
                target: "docx".to_string(),
                title: "Word".to_string(),
                install_hint: Some(HINT.to_string()),
            },
            PowerPackMember {
                kind: "kb_folder".to_string(),
                target: "8f2c9a40-0000-4000-8000-000000000001".to_string(),
                title: "周报模板".to_string(),
                install_hint: None,
            },
        ],
    }
}

#[test]
fn export_then_import_round_trips_the_list() {
    let text = build_file(&sample()).unwrap();
    let imported = parse_file(&text).unwrap();
    assert_eq!(imported.name, "写周报");
    assert_eq!(imported.version, 3);
    assert!(!imported.is_private);
    assert_eq!(imported.source, PACK_SOURCE_IMPORTED);
    assert_eq!(imported.source_ref.as_deref(), Some("pack-1"));
    assert!(imported.pack_id.is_empty() && !imported.pinned);
    assert_eq!(imported.members.len(), 2);
    let hint: serde_json::Value =
        serde_json::from_str(imported.members[0].install_hint.as_deref().unwrap()).unwrap();
    assert_eq!(
        hint,
        serde_json::from_str::<serde_json::Value>(HINT).unwrap()
    );
}

#[test]
fn export_file_carries_the_format_marker() {
    let value: serde_json::Value = serde_json::from_str(&build_file(&sample()).unwrap()).unwrap();
    assert_eq!(value["format"], FILE_FORMAT);
    assert_eq!(value["formatVersion"], FILE_FORMAT_VERSION);
    assert!(value["pack"].get("private").is_none());
}

#[test]
fn import_ignores_a_private_flag_in_the_file() {
    let text = r#"{"format":"stabledge.power-pack","formatVersion":1,
        "pack":{"name":"x","private":true}}"#;
    assert!(!parse_file(text).unwrap().is_private);
}

#[test]
fn import_rejects_wrong_format_and_bad_content() {
    let wrong = r#"{"format":"other","formatVersion":1,"pack":{"name":"x"}}"#;
    assert_eq!(
        parse_file(wrong).unwrap_err().code,
        POWER_PACK_IMPORT_INVALID
    );
    let future = r#"{"format":"stabledge.power-pack","formatVersion":2,"pack":{"name":"x"}}"#;
    assert!(parse_file(future).is_err());
    let bad_kind = r#"{"format":"stabledge.power-pack","formatVersion":1,
        "pack":{"name":"x","members":[{"kind":"prompt","target":"t"}]}}"#;
    assert_eq!(
        parse_file(bad_kind).unwrap_err().code,
        POWER_PACK_IMPORT_INVALID
    );
    assert!(parse_file("not json").is_err());
    assert!(parse_file(&" ".repeat(IMPORT_MAX_BYTES + 1)).is_err());
}

#[test]
fn import_fills_defaults_for_optional_fields() {
    let minimal = r#"{"format":"stabledge.power-pack","formatVersion":1,"pack":{"name":"最小"}}"#;
    let imported = parse_file(minimal).unwrap();
    assert_eq!(imported.version, 1);
    assert!(!imported.is_private);
    assert!(imported.members.is_empty());
    assert_eq!(imported.source_ref, None);
}
