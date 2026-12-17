//! 企业通知上限：线上值解析、取更严、作用域复核与只在变化时给出新策略。

use serde_json::json;

use super::{
    effective, parse_wire, CapSlot, NotifyPolicy, NotifyPreview, HOST_EVENTS, NOTIFY_POLICY_CHANGED,
};
use crate::notify::prefs::Preview;

#[test]
fn missing_or_null_means_no_cap() {
    assert_eq!(parse_wire(None), None);
    assert_eq!(parse_wire(Some(&json!(null))), None);
}

#[test]
fn known_values_map_one_to_one() {
    assert_eq!(parse_wire(Some(&json!("full"))), Some(NotifyPreview::Full));
    assert_eq!(
        parse_wire(Some(&json!("source"))),
        Some(NotifyPreview::Source)
    );
    assert_eq!(parse_wire(Some(&json!("none"))), Some(NotifyPreview::None));
}

#[test]
fn unknown_values_fall_back_to_the_strictest() {
    for raw in [
        json!("FULL"),
        json!("summary"),
        json!(""),
        json!(1),
        json!({}),
    ] {
        assert_eq!(parse_wire(Some(&raw)), Some(NotifyPreview::None), "{raw}");
    }
}

#[test]
fn effective_level_is_the_stricter_one() {
    assert_eq!(effective(Preview::Full, None), Preview::Full);
    assert_eq!(effective(Preview::Hidden, None), Preview::Hidden);
    // 上限 full 等于没有上限。
    assert_eq!(
        effective(Preview::Source, Some(NotifyPreview::Full)),
        Preview::Source
    );
    assert_eq!(
        effective(Preview::Full, Some(NotifyPreview::Source)),
        Preview::Source
    );
    // 用户自己更严时不放宽。
    assert_eq!(
        effective(Preview::Hidden, Some(NotifyPreview::Source)),
        Preview::Hidden
    );
    assert_eq!(
        effective(Preview::Source, Some(NotifyPreview::None)),
        Preview::Hidden
    );
}

#[test]
fn set_reports_a_change_only_when_the_value_moves() {
    let slot = CapSlot::new();
    let source = NotifyPolicy {
        preview_max: Some(NotifyPreview::Source),
    };
    assert_eq!(
        slot.set_if(|| true, Some(NotifyPreview::Source)),
        Ok(Some(source))
    );
    assert_eq!(slot.set_if(|| true, Some(NotifyPreview::Source)), Ok(None));
    assert_eq!(slot.get(), source);
    assert_eq!(
        slot.set_if(|| true, None),
        Ok(Some(NotifyPolicy::default()))
    );
    assert_eq!(slot.get().preview_max, None);
}

#[test]
fn stale_scope_writes_nothing() {
    let slot = CapSlot::new();
    assert_eq!(slot.set_if(|| false, Some(NotifyPreview::None)), Err(()));
    assert_eq!(slot.get(), NotifyPolicy::default());
}

#[test]
fn reset_clears_and_reports_only_when_there_was_a_cap() {
    let slot = CapSlot::new();
    assert_eq!(slot.reset(), None);
    assert_eq!(
        slot.set_if(|| true, Some(NotifyPreview::None)),
        Ok(Some(NotifyPolicy {
            preview_max: Some(NotifyPreview::None),
        }))
    );
    assert_eq!(slot.reset(), Some(NotifyPolicy::default()));
    assert_eq!(slot.get(), NotifyPolicy::default());
}

#[test]
fn event_name_is_registered_for_codegen() {
    let names: Vec<&str> = HOST_EVENTS.iter().map(|&(_, value)| value).collect();
    assert_eq!(names, [NOTIFY_POLICY_CHANGED]);
    assert!(crate::ipc::constants::events::ALL
        .iter()
        .all(|&(_, value)| value != NOTIFY_POLICY_CHANGED));
}

#[test]
fn payload_is_snake_case_with_null_for_no_cap() {
    let none = serde_json::to_value(NotifyPolicy::default()).expect("serialize");
    assert_eq!(none, json!({ "preview_max": null }));
    let hidden = serde_json::to_value(NotifyPolicy {
        preview_max: Some(NotifyPreview::None),
    })
    .expect("serialize");
    assert_eq!(hidden, json!({ "preview_max": "none" }));
}
