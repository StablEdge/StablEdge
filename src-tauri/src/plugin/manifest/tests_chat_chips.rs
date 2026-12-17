//! 对话包裹（`contributions.chat_chips` / `action: "insert"` 示例卡 / i18n 包裹文字）的清单校验。

use super::tests::v3_manifest;
use super::tests_surfaces::{parse, rejected_field};
use super::*;
use serde_json::json;

const ICON: &str = "payload/resources/chips/report.svg";
const FILE: &str = "payload/resources/chips/sample.png";
const FIELD_CHIPS: &str = "contributions.chat_chips";

fn with_chips(chips: serde_json::Value) -> serde_json::Value {
    let mut value = v3_manifest();
    value["files"][ICON] = "e".repeat(64).into();
    value["files"][FILE] = "f".repeat(64).into();
    value["contributions"]["chat_chips"] = chips;
    value
}

fn chip(extra: serde_json::Value) -> serde_json::Value {
    let mut chip = json!({"id": "weekly-report", "title": "周报模板"});
    for (key, item) in extra.as_object().unwrap() {
        chip[key] = item.clone();
    }
    chip
}

fn insert_card(chip_id: serde_json::Value) -> serde_json::Value {
    json!({"id": "weekly", "label": "带上周报模板", "action": "insert", "chip": chip_id})
}

/// 没有 Worker、没有界面，只有包裹和 insert 卡的清单。
fn chips_only(chips: serde_json::Value, files: serde_json::Value) -> serde_json::Value {
    let mut value = v3_manifest();
    value["contributions"] = json!({
        "chat_chips": chips,
        "starter_cards": [insert_card(json!("weekly-report"))]
    });
    value["workers"] = json!([]);
    value["requested_permissions"] = json!([]);
    value["required_services"] = json!([]);
    value["files"] = files;
    value
}

fn is_resource_invalid(value: serde_json::Value) -> bool {
    matches!(parse(value), Err(ManifestError::ChatChipResourceInvalid(_)))
}

#[test]
fn full_chip_with_insert_card_validates() {
    let mut value = with_chips(json!([chip(json!({
        "description": "带上本周模板和示例图",
        "icon": ICON,
        "content": {"text": "按这份模板写本周周报\n参考附图", "files": [FILE]},
        "open": {"kind": "workspace", "id": "workspace"}
    }))]));
    value["contributions"]["starter_cards"] = json!([insert_card(json!("weekly-report"))]);
    let manifest = parse(value).expect("valid chat chip");
    let contributions = manifest.contributions.unwrap();
    let chip = contributions.chat_chip("weekly-report").unwrap();
    assert_eq!(chip.static_files(), [FILE.to_owned()]);
    assert_eq!(
        chip.open.as_ref().unwrap().kind,
        PluginChatChipOpenKind::Workspace
    );
    assert_eq!(
        contributions.starter_cards[0].action_or_default(),
        PluginStarterAction::Insert
    );
}

#[test]
fn defaults_are_not_serialized_into_signing_bytes() {
    let manifest = parse(with_chips(json!([chip(json!({}))]))).unwrap();
    let serialized = serde_json::to_value(manifest.contributions.unwrap()).unwrap();
    assert_eq!(
        serialized["chat_chips"],
        json!([{"id": "weekly-report", "title": "周报模板"}])
    );
}

#[test]
fn resource_paths_must_stay_in_payload_and_files() {
    for path in [
        "payload/../outside.png",
        "payload\\resources\\chips\\sample.png",
        "https://example.com/a.png",
        "data:image/png;base64,AAAA",
        "/payload/resources/chips/sample.png",
        "payload/resources/chips/missing.png",
    ] {
        assert!(
            is_resource_invalid(with_chips(json!([chip(json!({"icon": path}))]))),
            "icon {path}"
        );
        assert!(
            is_resource_invalid(with_chips(json!([chip(
                json!({"content": {"files": [path]}})
            )]))),
            "file {path}"
        );
    }
}

#[test]
fn open_must_point_at_declared_surface() {
    for open in [
        json!({"kind": "workspace", "id": "missing"}),
        json!({"kind": "window", "id": "workspace"}),
        json!({"kind": "page"}),
        json!({"kind": "none", "id": "workspace"}),
    ] {
        assert_eq!(
            rejected_field(with_chips(json!([chip(json!({"open": open.clone()}))]))),
            "contributions.chat_chips.open",
            "{open}"
        );
    }
    assert!(parse(with_chips(json!([chip(json!({"open": {"kind": "none"}}))]))).is_ok());
    assert!(parse(with_chips(json!([chip(
        json!({"open": {"kind": "tab", "id": "x"}})
    )])))
    .is_err());
}

#[test]
fn rejects_bad_chip_bodies_and_counts() {
    let eleven: Vec<String> = (0..11)
        .map(|index| format!("payload/f{index}.md"))
        .collect();
    let mut too_many_files = with_chips(json!([chip(json!({"content": {"files": eleven}}))]));
    for index in 0..11 {
        too_many_files["files"][format!("payload/f{index}.md")] = "a".repeat(64).into();
    }
    let seventeen: Vec<_> = (0..17)
        .map(|index| chip(json!({"id": format!("chip-{index}")})))
        .collect();
    let cases = [
        with_chips(json!([chip(json!({"title": ""}))])),
        with_chips(json!([chip(json!({"title": "一".repeat(41)}))])),
        with_chips(json!([chip(json!({"title": "两行\n标题"}))])),
        with_chips(json!([chip(json!({"description": "x".repeat(201)}))])),
        with_chips(json!([chip(
            json!({"content": {"text": "x".repeat(2001)}})
        )])),
        with_chips(json!([chip(json!({"content": {"files": [FILE, FILE]}}))])),
        with_chips(json!([chip(json!({"id": "Bad Id"}))])),
        with_chips(json!([chip(json!({})), chip(json!({}))])),
        with_chips(json!(seventeen)),
        too_many_files,
    ];
    for value in cases {
        assert_eq!(rejected_field(value), FIELD_CHIPS);
    }
    assert!(parse(with_chips(json!([chip(json!({"title": "一".repeat(40)}))]))).is_ok());
}

#[test]
fn insert_cards_must_reference_declared_chip() {
    let with_card = |card: serde_json::Value| {
        let mut value = with_chips(json!([chip(json!({}))]));
        value["contributions"]["starter_cards"] = json!([card]);
        value
    };
    for card in [
        insert_card(json!("missing")),
        json!({"id": "weekly", "label": "引入", "action": "insert"}),
        json!({"id": "weekly", "label": "填入", "chip": "weekly-report"}),
        json!({"id": "weekly", "label": "发送", "action": "send", "chip": "weekly-report"}),
    ] {
        assert_eq!(
            rejected_field(with_card(card.clone())),
            "contributions.starter_cards",
            "{card}"
        );
    }
}

#[test]
fn chips_only_plugin_without_worker_or_files_is_accepted() {
    assert!(parse(chips_only(json!([chip(json!({}))]), json!({}))).is_ok());
    let manifest = parse(chips_only(
        json!([chip(json!({"icon": ICON, "content": {"files": [FILE]}}))]),
        json!({ICON: "e".repeat(64), FILE: "f".repeat(64)}),
    ))
    .expect("chips with resources and files table");
    assert!(manifest.workers.is_empty());
}

#[test]
fn chips_with_resources_need_files_table() {
    assert_eq!(
        rejected_field(chips_only(json!([chip(json!({"icon": ICON}))]), json!({}))),
        "files"
    );
}

#[test]
fn i18n_may_only_translate_declared_chips() {
    let i18n = |chips: serde_json::Value| {
        let mut value = with_chips(json!([chip(json!({}))]));
        value["i18n"] = json!({
            "default_locale": "en-US",
            "languages": [{
                "locale": "en-US",
                "label": "English",
                "display_name": "Notes",
                "workspaces": {"workspace": {"title": "Workspace"}},
                "chat_chips": chips
            }]
        });
        value
    };
    assert!(parse(i18n(json!({
        "weekly-report": {"title": "Weekly report", "description": "This week's outline"}
    })))
    .is_ok());
    for bad in [
        json!({"missing": {"title": "Missing"}}),
        json!({"weekly-report": {"title": ""}}),
        json!({"weekly-report": {"title": "x".repeat(41)}}),
    ] {
        assert!(
            matches!(parse(i18n(bad.clone())), Err(ManifestError::I18nInvalid(_))),
            "{bad}"
        );
    }
}
