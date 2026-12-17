//! `pick_window` 的纯逻辑单测：key、序列化形状、注册表、提交整形。建窗要桌面会话，不在这里测。

use super::normalize::{SubmitError, MAX_LABEL_CHARS, MAX_SUBMITTED_TARGETS};
use super::*;
use crate::focus::capture::WindowInfo;
use crate::focus::region::{RelativeRect, MAX_MASKS};

fn window_info(hwnd: i64, pid: u32, minimized: bool) -> WindowInfo {
    WindowInfo {
        hwnd,
        title: format!("w{hwnd}"),
        process_name: "App.exe".into(),
        pid,
        width: 800,
        height: 600,
        minimized,
    }
}

fn picked(target: FocusTarget, label: &str) -> PickedTarget {
    PickedTarget {
        key: "bogus".into(),
        target,
        label: label.into(),
        minimized: false,
    }
}

const RECT: RelativeRect = RelativeRect {
    x: 0.1,
    y: 0.1,
    width: 0.2,
    height: 0.2,
};

#[test]
fn keys_follow_the_draft_format() {
    assert_eq!(target_key(&FocusTarget::Display { index: 1 }), "display:1");
    assert_eq!(target_key(&FocusTarget::Window { hwnd: 42 }), "window:42");
}

#[test]
fn outcome_serializes_to_bridge_shape() {
    let ok = PickOutcome::Picked {
        targets: vec![],
        regions: HashMap::new(),
    };
    assert_eq!(
        serde_json::to_value(&ok).unwrap(),
        serde_json::json!({ "status": "ok", "targets": [], "regions": {} })
    );
    assert_eq!(
        serde_json::to_value(PickOutcome::Cancelled).unwrap(),
        serde_json::json!({ "status": "cancelled" })
    );
}

#[test]
fn errors_carry_message_keys_not_text() {
    assert_eq!(PickError::Busy.message_key(), MESSAGE_KEY_BUSY);
    assert_eq!(
        PickError::Unavailable("x".into()).message_key(),
        MESSAGE_KEY_UNAVAILABLE
    );
    assert_eq!(PickError::Timeout.message_key(), MESSAGE_KEY_TIMEOUT);
    assert_eq!(
        PickError::Timeout.message_params(),
        vec![(MESSAGE_PARAM_MINUTES, PICK_TIMEOUT_MINUTES.to_string())]
    );
    assert!(PickError::Busy.message_params().is_empty());
    assert_eq!(PICK_TIMEOUT, Duration::from_secs(600));
}

/// 注册表是进程级单例：几种情况放在一个用例里按顺序跑，免得并行用例互相看到对方的登记。
#[test]
fn registry_allows_one_pick_at_a_time_and_settles_once() {
    let request = PickRequest {
        initial: None,
        exclude_pids: vec![7],
        exclude_hwnds: vec![70],
    };
    let mut first = registry::register("t-a", request.clone()).expect("first pick");
    assert_eq!(
        registry::register("t-b", PickRequest::default()).unwrap_err(),
        PickError::Busy
    );
    assert_eq!(request_of("t-a").unwrap().exclude_pids, vec![7]);
    assert_eq!(request_of("t-a").unwrap().exclude_hwnds, vec![70]);
    assert!(request_of("t-b").is_none());
    assert!(settle("t-a", PickOutcome::Cancelled));
    assert!(
        !settle("t-a", PickOutcome::Cancelled),
        "second settle is a no-op"
    );
    assert_eq!(first.try_recv().unwrap(), PickOutcome::Cancelled);
    assert!(request_of("t-a").is_none());

    let mut second = registry::register("t-c", PickRequest::default()).expect("free again");
    registry::forget("t-c");
    assert!(!registry::is_pending("t-c"));
    assert!(second.try_recv().is_err(), "forget drops the sender");
}

#[cfg(feature = "gui")]
#[test]
fn picker_labels_round_trip() {
    let label = window::label_for("abc");
    assert_eq!(label, "focus-picker-abc");
    assert_eq!(pick_id_of(&label), Some("abc"));
    assert_eq!(pick_id_of("focus-picker-"), None);
    assert_eq!(pick_id_of("plugin-window-1"), None);
}

#[test]
fn submission_recomputes_keys_and_drops_excluded_and_duplicate_windows() {
    let windows = [window_info(1, 100, true), window_info(2, 200, false)];
    let targets = vec![
        picked(
            FocusTarget::Display { index: 0 },
            "  Display 1 · 1920×1080 ",
        ),
        picked(FocusTarget::Window { hwnd: 1 }, "App · w1"),
        picked(FocusTarget::Window { hwnd: 1 }, "dup"),
        picked(FocusTarget::Window { hwnd: 2 }, "Terminal"),
        picked(FocusTarget::Window { hwnd: 3 }, ""),
    ];
    let regions = HashMap::from([
        (
            "window:1".to_owned(),
            FocusRegions {
                crop: Some(RECT),
                masks: vec![],
            },
        ),
        (
            "window:2".to_owned(),
            FocusRegions {
                crop: Some(RECT),
                masks: vec![],
            },
        ),
        ("display:0".to_owned(), FocusRegions::default()),
        ("window:9".to_owned(), FocusRegions::default()),
    ]);
    let (kept, kept_regions) =
        normalize_submission(targets, regions, &[200], &[], &windows).expect("valid");
    let keys: Vec<_> = kept.iter().map(|t| t.key.as_str()).collect();
    assert_eq!(keys, ["display:0", "window:1", "window:3"]);
    assert_eq!(kept[0].label, "Display 1 · 1920×1080");
    assert!(
        kept[1].minimized,
        "minimized comes from the live window list"
    );
    assert_eq!(kept[2].label, "window:3", "empty label falls back to key");
    assert_eq!(
        kept_regions.len(),
        1,
        "only non-empty regions of kept targets"
    );
    assert!(kept_regions.contains_key("window:1"));
}

#[test]
fn submission_drops_excluded_window_handles_but_keeps_their_siblings() {
    // 窗口 1 是终端版所在的那扇；同进程的窗口 2 照常保留。列不出来的句柄也按句柄丢。
    let windows = [window_info(1, 100, false), window_info(2, 100, false)];
    let targets = vec![
        picked(FocusTarget::Window { hwnd: 1 }, "own"),
        picked(FocusTarget::Window { hwnd: 2 }, "sibling"),
        picked(FocusTarget::Window { hwnd: 9 }, "gone"),
    ];
    let (kept, _) =
        normalize_submission(targets, HashMap::new(), &[], &[1, 9], &windows).expect("valid");
    let keys: Vec<_> = kept.iter().map(|t| t.key.as_str()).collect();
    assert_eq!(keys, ["window:2"]);
}

#[test]
fn submission_rejects_too_many_masks_and_targets() {
    let target = picked(FocusTarget::Display { index: 0 }, "d");
    let regions = HashMap::from([(
        "display:0".to_owned(),
        FocusRegions {
            crop: None,
            masks: vec![RECT; MAX_MASKS + 1],
        },
    )]);
    assert!(matches!(
        normalize_submission(vec![target.clone()], regions, &[], &[], &[]),
        Err(SubmitError::InvalidRegions { .. })
    ));
    let many = vec![target; MAX_SUBMITTED_TARGETS + 1];
    assert_eq!(
        normalize_submission(many, HashMap::new(), &[], &[], &[]).unwrap_err(),
        SubmitError::TooManyTargets(MAX_SUBMITTED_TARGETS + 1)
    );
}

#[test]
fn labels_are_trimmed_and_capped() {
    let long = "x".repeat(MAX_LABEL_CHARS + 10);
    let (kept, _) = normalize_submission(
        vec![picked(
            FocusTarget::Display { index: 2 },
            &format!("a\u{7}{long}"),
        )],
        HashMap::new(),
        &[],
        &[],
        &[],
    )
    .unwrap();
    assert_eq!(kept[0].label.chars().count(), MAX_LABEL_CHARS);
    assert!(kept[0].label.starts_with("ax"));
}
