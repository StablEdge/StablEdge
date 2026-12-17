use super::*;
use crate::plugin::starter::resolve::tests::manifest_json;
use serde_json::json;

const KEY: &str = "user\u{0}com.example.notes";
const VERSION: &str = "1.0.0";
const LOCALE: &str = "zh-CN";
const INTERVAL: Duration = Duration::from_secs(600);

fn manifest() -> PluginManifest {
    serde_json::from_value(manifest_json()).unwrap()
}

fn cards(count: usize) -> DynamicStarterCards {
    DynamicStarterCards {
        cards: (0..count)
            .map(|index| {
                serde_json::from_value(json!({"id": format!("card-{index}"), "label": "x"}))
                    .unwrap()
            })
            .collect(),
        expires_at: None,
    }
}

#[test]
fn parse_keeps_valid_cards_drops_bad_ones_and_caps_at_three() {
    let response = json!({
        "cards": [
            {"id": "ok", "label": "OK",
             "background": {"light": {"image": "payload/resources/card.webp"}}},
            {"id": "remote", "label": "Remote bg",
             "background": {"light": {"image": "https://x.test/a.png"}}},
            {"id": "bad-method", "label": "Bad", "action": "invoke",
             "worker": "main", "method": "topbar.x"},
            {"id": "ok", "label": "Duplicate"},
            {"id": "html", "label": "Has unknown field", "html": "<b>x</b>"},
            {"id": "third", "label": "Third"},
            {"id": "fourth", "label": "Fourth"}
        ],
        "expires_at": 1_900_000_000_000_i64
    });
    let parsed = parse_starter_list(&response.to_string(), &manifest()).unwrap();
    let ids: Vec<_> = parsed.cards.iter().map(|card| card.id.as_str()).collect();
    assert_eq!(ids, ["ok", "remote", "third"]);
    assert!(parsed.cards[0].background.is_some());
    assert!(
        parsed.cards[1].background.is_none(),
        "invalid background is dropped, card kept"
    );
    assert_eq!(parsed.expires_at, Some(1_900_000_000_000));
}

#[test]
fn parse_rejects_malformed_or_oversized_responses() {
    let manifest = manifest();
    assert!(parse_starter_list("not json", &manifest).is_none());
    assert!(parse_starter_list(r#"{"cards": [], "extra": 1}"#, &manifest).is_none());
    let huge = format!(
        r#"{{"cards": [], "pad": "{}"}}"#,
        "x".repeat(MAX_STARTER_LIST_RESPONSE_BYTES)
    );
    assert!(parse_starter_list(&huge, &manifest).is_none());
    assert!(parse_starter_list("{}", &manifest)
        .unwrap()
        .cards
        .is_empty());
}

#[test]
fn refresh_is_throttled_by_interval_and_in_flight_state() {
    let cache = StarterCache::default();
    let start = Instant::now();
    assert!(cache.begin_refresh(KEY, VERSION, LOCALE, INTERVAL, start));
    assert!(
        !cache.begin_refresh(KEY, VERSION, LOCALE, INTERVAL, start),
        "in flight"
    );
    cache.finish_refresh(KEY, VERSION, LOCALE, Some(cards(2)));
    assert!(!cache.begin_refresh(
        KEY,
        VERSION,
        LOCALE,
        INTERVAL,
        start + Duration::from_secs(10)
    ));
    assert!(cache.begin_refresh(KEY, VERSION, LOCALE, INTERVAL, start + INTERVAL));
    assert_eq!(
        cache.snapshot(KEY, VERSION, LOCALE, 0).cards.len(),
        2,
        "old cache kept while refreshing"
    );
}

#[test]
fn failure_keeps_previous_cards() {
    let cache = StarterCache::default();
    let start = Instant::now();
    assert!(cache.begin_refresh(KEY, VERSION, LOCALE, INTERVAL, start));
    cache.finish_refresh(KEY, VERSION, LOCALE, Some(cards(1)));
    assert!(cache.begin_refresh(KEY, VERSION, LOCALE, INTERVAL, start + INTERVAL));
    cache.finish_refresh(KEY, VERSION, LOCALE, None);
    assert_eq!(cache.snapshot(KEY, VERSION, LOCALE, 0).cards.len(), 1);
}

#[test]
fn retry_delay_backs_off_then_falls_back_to_the_interval() {
    assert_eq!(retry_delay(0, INTERVAL), INTERVAL);
    assert_eq!(retry_delay(1, INTERVAL), RETRY_FIRST_AFTER_FAILURE);
    assert_eq!(retry_delay(2, INTERVAL), RETRY_SECOND_AFTER_FAILURE);
    assert_eq!(retry_delay(3, INTERVAL), INTERVAL);
    assert_eq!(retry_delay(u32::MAX, INTERVAL), INTERVAL);
    let short = Duration::from_secs(10);
    assert_eq!(
        retry_delay(2, short),
        short,
        "never longer than the interval"
    );
}

#[test]
fn consecutive_failures_back_off_and_a_success_resets() {
    let cache = StarterCache::default();
    let mut at = Instant::now();
    assert!(cache.begin_refresh(KEY, VERSION, LOCALE, INTERVAL, at));
    for delay in [
        RETRY_FIRST_AFTER_FAILURE,
        RETRY_SECOND_AFTER_FAILURE,
        INTERVAL,
    ] {
        cache.finish_refresh(KEY, VERSION, LOCALE, None);
        let early = at + delay - Duration::from_secs(1);
        assert!(!cache.begin_refresh(KEY, VERSION, LOCALE, INTERVAL, early));
        at += delay;
        assert!(cache.begin_refresh(KEY, VERSION, LOCALE, INTERVAL, at));
    }
    cache.finish_refresh(KEY, VERSION, LOCALE, Some(cards(1)));
    assert!(
        !cache.begin_refresh(
            KEY,
            VERSION,
            LOCALE,
            INTERVAL,
            at + RETRY_FIRST_AFTER_FAILURE
        ),
        "back to the normal interval after a success"
    );
}

#[test]
fn forget_plugin_drops_every_account_of_that_plugin_only() {
    let cache = StarterCache::default();
    let start = Instant::now();
    let other_account = cache_key("other", "com.example.notes");
    let other_plugin = cache_key("user", "com.example.notes2");
    for key in [KEY, other_account.as_str(), other_plugin.as_str()] {
        assert!(cache.begin_refresh(key, VERSION, LOCALE, INTERVAL, start));
        cache.finish_refresh(key, VERSION, LOCALE, Some(cards(1)));
    }
    cache.forget_plugin("com.example.notes");
    assert!(cache.snapshot(KEY, VERSION, LOCALE, 0).cards.is_empty());
    assert!(cache
        .snapshot(&other_account, VERSION, LOCALE, 0)
        .cards
        .is_empty());
    assert_eq!(
        cache
            .snapshot(&other_plugin, VERSION, LOCALE, 0)
            .cards
            .len(),
        1
    );
    assert!(
        cache.begin_refresh(KEY, VERSION, LOCALE, INTERVAL, start),
        "refetched right away"
    );
}

#[test]
fn version_or_locale_change_invalidates_cache_and_ignores_stale_results() {
    let cache = StarterCache::default();
    let start = Instant::now();
    assert!(cache.begin_refresh(KEY, VERSION, LOCALE, INTERVAL, start));
    cache.finish_refresh(KEY, VERSION, LOCALE, Some(cards(1)));
    assert!(cache.snapshot(KEY, "2.0.0", LOCALE, 0).cards.is_empty());
    assert!(cache.begin_refresh(KEY, VERSION, "en-US", INTERVAL, start));
    cache.finish_refresh(KEY, VERSION, LOCALE, Some(cards(3)));
    assert!(cache.snapshot(KEY, VERSION, "en-US", 0).cards.is_empty());
}

#[test]
fn expired_cards_are_hidden() {
    let cache = StarterCache::default();
    assert!(cache.begin_refresh(KEY, VERSION, LOCALE, INTERVAL, Instant::now()));
    let mut expiring = cards(1);
    expiring.expires_at = Some(1_000);
    cache.finish_refresh(KEY, VERSION, LOCALE, Some(expiring));
    assert_eq!(cache.snapshot(KEY, VERSION, LOCALE, 999).cards.len(), 1);
    assert!(cache.snapshot(KEY, VERSION, LOCALE, 1_000).cards.is_empty());
}

#[test]
fn refresh_interval_has_default_and_floor() {
    let provider = |refresh_seconds| PluginStarterProviderContribution {
        worker: "main".into(),
        method: "starter.list".into(),
        refresh_seconds,
    };
    assert_eq!(refresh_interval(&provider(None)), Duration::from_secs(600));
    assert_eq!(
        refresh_interval(&provider(Some(10))),
        Duration::from_secs(300)
    );
    assert_eq!(
        refresh_interval(&provider(Some(900))),
        Duration::from_secs(900)
    );
}

#[test]
fn dynamic_insert_cards_need_a_declared_chip() {
    let mut value = manifest_json();
    value["contributions"]["chat_chips"] = json!([{"id": "weekly-report", "title": "周报"}]);
    let manifest: PluginManifest = serde_json::from_value(value).unwrap();
    let response = json!({
        "cards": [
            {"id": "weekly", "label": "引入", "action": "insert", "chip": "weekly-report"},
            {"id": "ghost", "label": "未声明", "action": "insert", "chip": "missing"},
            {"id": "bare", "label": "没带 chip", "action": "insert"},
            {"id": "fill", "label": "填入带 chip", "chip": "weekly-report"}
        ]
    });
    let parsed = parse_starter_list(&response.to_string(), &manifest).unwrap();
    let ids: Vec<_> = parsed.cards.iter().map(|card| card.id.as_str()).collect();
    assert_eq!(ids, ["weekly"]);
    assert_eq!(parsed.cards[0].chip.as_deref(), Some("weekly-report"));
}
