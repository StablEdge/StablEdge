use serde_json::json;

use super::*;
use crate::focus::region::MAX_MASKS;

fn rect() -> Value {
    json!({ "x": 0.1, "y": 0.1, "width": 0.2, "height": 0.2 })
}

#[test]
fn targets_of_all_three_kinds_parse() {
    let params = json!({ "targets": [
        { "kind": "terminal", "shell_id": " s1 " },
        { "kind": "display", "target": { "kind": "display", "index": 1 } },
        { "kind": "window", "target": { "kind": "window", "hwnd": 42 },
          "label": "  Feishu · chat  ", "regions": { "masks": [rect()] } },
    ]});
    let specs = parse_targets(&params).unwrap();
    assert_eq!(
        specs[0],
        TargetSpec::Terminal {
            shell_id: "s1".into()
        }
    );
    match &specs[1] {
        TargetSpec::Visual {
            target,
            label,
            regions,
        } => {
            assert_eq!(*target, FocusTarget::Display { index: 1 });
            assert_eq!(*label, None);
            assert_eq!(*regions, FocusRegions::default());
        }
        other => panic!("unexpected {other:?}"),
    }
    match &specs[2] {
        TargetSpec::Visual {
            target,
            label,
            regions,
        } => {
            assert_eq!(*target, FocusTarget::Window { hwnd: 42 });
            assert_eq!(label.as_deref(), Some("Feishu · chat"));
            assert_eq!(regions.masks.len(), 1);
        }
        other => panic!("unexpected {other:?}"),
    }
    assert_eq!(count_kinds(&specs), (1, 2));
}

#[test]
fn kind_must_match_the_target() {
    let params = json!({ "targets": [
        { "kind": "display", "target": { "kind": "window", "hwnd": 1 } },
    ]});
    let error = parse_targets(&params).unwrap_err();
    assert_eq!(error.code, codes::BAD_REQUEST);
}

#[test]
fn unknown_kinds_and_blank_shell_ids_are_rejected() {
    for target in [
        json!({ "kind": "printer" }),
        json!({ "kind": "terminal", "shell_id": "  " }),
        json!({ "kind": "window" }),
    ] {
        let error = parse_targets(&json!({ "targets": [target] })).unwrap_err();
        assert_eq!(error.code, codes::BAD_REQUEST);
    }
}

#[test]
fn an_empty_or_missing_target_list_is_a_bad_request() {
    for params in [
        json!({}),
        json!({ "targets": [] }),
        json!({ "targets": "x" }),
    ] {
        assert_eq!(parse_targets(&params).unwrap_err().code, codes::BAD_REQUEST);
    }
}

#[test]
fn regions_default_to_nothing_and_too_many_masks_hit_the_limit() {
    assert_eq!(parse_regions(None).unwrap(), FocusRegions::default());
    assert_eq!(
        parse_regions(Some(&Value::Null)).unwrap(),
        FocusRegions::default()
    );
    let bad = parse_regions(Some(&json!({ "masks": "nope" }))).unwrap_err();
    assert_eq!(bad.code, codes::BAD_REQUEST);
    let masks: Vec<Value> = (0..=MAX_MASKS).map(|_| rect()).collect();
    let over = parse_regions(Some(&json!({ "masks": masks }))).unwrap_err();
    assert_eq!(over.code, codes::FOCUS_LIMIT);
}

#[test]
fn watch_ids_must_be_a_non_empty_list_of_strings() {
    let ids = parse_watch_ids(&json!({ "watch_ids": [" w1 ", "", 3, "w2"] })).unwrap();
    assert_eq!(ids, vec!["w1".to_owned(), "w2".to_owned()]);
    for params in [
        json!({}),
        json!({ "watch_ids": [] }),
        json!({ "watch_ids": [""] }),
    ] {
        assert_eq!(
            parse_watch_ids(&params).unwrap_err().code,
            codes::BAD_REQUEST
        );
    }
}

#[test]
fn client_identity_ignores_zero_and_wrong_types() {
    assert_eq!(
        parse_client(&json!({ "client_pid": 1200, "console_hwnd": 65_552 })),
        ClientInfo {
            pid: Some(1200),
            console_hwnd: Some(65_552),
        }
    );
    assert_eq!(
        parse_client(&json!({ "client_pid": 0, "console_hwnd": "x" })),
        ClientInfo::default()
    );
    assert_eq!(
        parse_client(&json!({ "client_pid": u64::MAX })),
        ClientInfo::default()
    );
}

#[test]
fn requirement_is_optional_but_bounded() {
    assert_eq!(parse_requirement(&json!({})).unwrap(), "");
    assert_eq!(
        parse_requirement(&json!({ "requirement": "  盯着报错  " })).unwrap(),
        "盯着报错"
    );
    let long = "字".repeat(MAX_REQUIREMENT_CHARS + 1);
    let error = parse_requirement(&json!({ "requirement": long })).unwrap_err();
    assert_eq!(error.code, codes::FOCUS_LIMIT);
}
