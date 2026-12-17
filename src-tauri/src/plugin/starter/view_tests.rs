//! 示例卡「查看」：动态卡只丢 view、列表填 view、缓存按最新快照取、找卡的错误顺序。

use serde_json::json;

use super::provider::{parse_starter_list, StarterCache};
use super::resolve::tests::{manifest_json, record};
use super::resolve::{resolve_plugin_cards, DynamicStarterCards};
use super::view::PluginStarterCardSource;
use super::view_target::{find_starter_view, StarterViewOpenError};
use crate::plugin::manifest::{
    PluginManifest, STARTER_VIEW_DEFAULT_HEIGHT, STARTER_VIEW_DEFAULT_WIDTH,
};
use crate::plugin::registry::PluginRecord;

const WORKSPACE: &str = "main";
const ICON: &str = "payload/resources/card.webp";
const ICON_URL: &str = "data:image/webp;base64,AAAA";
const VERSION: &str = "1.0.0";
const NOW_MS: i64 = 1_000;

fn manifest() -> PluginManifest {
    serde_json::from_value(manifest_json()).expect("manifest")
}

fn with_view(view: serde_json::Value) -> PluginRecord {
    let mut value = manifest_json();
    value["contributions"]["starter_cards"][0]["view"] = view;
    value["i18n"]["languages"][1]["starter_cards"]["today"]["view_label"] = json!("看看");
    let mut record = record(true);
    record.manifest = serde_json::from_value(value).expect("manifest");
    record
}

/// 一张动态卡带着 `view` 交给 `parse_starter_list`，返回解析后这张卡的 view 是否还在。
fn dynamic_view_kept(view: serde_json::Value) -> bool {
    let body = json!({"cards": [{"id": "dyn", "label": "Dyn", "view": view}]});
    let parsed = parse_starter_list(&body.to_string(), &manifest()).expect("list");
    assert_eq!(parsed.cards.len(), 1, "card itself must stay");
    parsed.cards[0].view.is_some()
}

#[test]
fn dynamic_card_drops_only_an_invalid_view() {
    assert!(dynamic_view_kept(
        json!({"workspace": WORKSPACE, "ref": "r1"})
    ));
    let rejected = [
        json!({"workspace": "absent"}),
        json!({"workspace": WORKSPACE, "unknown": true}),
        json!({"workspace": WORKSPACE, "size": {"width": 10_000, "height": 300}}),
        json!({"workspace": WORKSPACE, "label": "   "}),
        json!({"workspace": WORKSPACE, "ref": "a".repeat(1_000)}),
        json!({"workspace": WORKSPACE, "icon": "payload/resources/missing.png"}),
        json!("main"),
    ];
    for view in rejected {
        assert!(!dynamic_view_kept(view.clone()), "{view}");
    }
}

#[test]
fn resolved_card_carries_translated_label_icon_and_default_size() {
    let record = with_view(json!({"workspace": WORKSPACE, "label": "View", "icon": ICON}));
    let load = |path: &str| (path == ICON).then(|| ICON_URL.to_owned());
    let cards = resolve_plugin_cards(&record, "zh-CN", &DynamicStarterCards::default(), load);
    let card = cards
        .iter()
        .find(|card| card.card_id == "today")
        .expect("card");
    let view = card.view.as_ref().expect("view");
    assert_eq!(view.label.as_deref(), Some("看看"));
    assert_eq!(view.icon_url.as_deref(), Some(ICON_URL));
    assert_eq!(view.size.width, STARTER_VIEW_DEFAULT_WIDTH);
    assert_eq!(view.size.height, STARTER_VIEW_DEFAULT_HEIGHT);

    let english = resolve_plugin_cards(&record, "en-US", &DynamicStarterCards::default(), |_| None);
    for card in &english {
        let Some(view) = card.view.as_ref() else {
            assert_ne!(card.card_id, "today");
            continue;
        };
        assert_eq!(card.card_id, "today");
        assert_eq!(view.label.as_deref(), Some("View"));
        assert_eq!(view.icon_url, None, "unreadable icon drops only the icon");
    }
}

#[test]
fn latest_snapshot_ignores_locale_but_not_version_or_expiry() {
    let cache = StarterCache::default();
    let key = "user\u{0}com.example.notes";
    let interval = std::time::Duration::from_secs(1);
    assert!(cache.begin_refresh(key, VERSION, "en-US", interval, std::time::Instant::now()));
    let cards = DynamicStarterCards {
        cards: manifest().contributions.unwrap().starter_cards,
        expires_at: Some(NOW_MS + 1),
    };
    cache.finish_refresh(key, VERSION, "en-US", Some(cards));
    assert!(cache
        .snapshot(key, VERSION, "zh-CN", NOW_MS)
        .cards
        .is_empty());
    assert!(!cache.latest(key, VERSION, NOW_MS).cards.is_empty());
    assert!(cache.latest(key, "2.0.0", NOW_MS).cards.is_empty());
    assert!(cache.latest(key, VERSION, NOW_MS + 1).cards.is_empty());
}

#[test]
fn find_starter_view_checks_listing_then_status_then_view() {
    let record = with_view(json!({"workspace": WORKSPACE, "ref": "r1"}));
    let empty = DynamicStarterCards::default();
    let find = |record: Option<&PluginRecord>, card: &str, source| {
        find_starter_view(record, &empty, card, source, "en-US")
    };
    let view = find(Some(&record), "today", PluginStarterCardSource::Static).expect("view");
    assert_eq!(view.reference.as_deref(), Some("r1"));
    let not_found = find(Some(&record), "missing", PluginStarterCardSource::Static);
    assert_eq!(not_found, Err(StarterViewOpenError::CardNotFound));
    let wrong_source = find(Some(&record), "today", PluginStarterCardSource::Dynamic);
    assert_eq!(wrong_source, Err(StarterViewOpenError::CardNotFound));
    let plain = find(Some(&record), "open", PluginStarterCardSource::Static);
    assert_eq!(plain, Err(StarterViewOpenError::NotDeclared));
    let missing = find(None, "today", PluginStarterCardSource::Static);
    assert_eq!(missing, Err(StarterViewOpenError::PluginDisabled));
    let mut disabled = record.clone();
    disabled.status = "disabled".to_owned();
    let disabled = find(Some(&disabled), "today", PluginStarterCardSource::Static);
    assert_eq!(disabled, Err(StarterViewOpenError::PluginDisabled));
}
