use serde_json::json;

use super::*;
use crate::plugin::generated_workspace_protocol::errors as wire;

#[test]
fn start_requires_user_activation() {
    let params = json!({ "phase": "start", "drag_id": "d1" });
    let error = admit(&params, false).unwrap_err();
    assert_eq!(error.code, wire::PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED);
    assert_eq!(admit(&params, true).unwrap(), None);
}

/// end 不看手势（瞬时激活会过期），改由宿主会话与主键状态把关。
#[test]
fn end_is_admitted_without_activation() {
    let params = json!({ "phase": "end", "drag_id": "d1" });
    assert_eq!(admit(&params, false).unwrap(), None);
}

/// move / cancel 不走中继（move 走轮询，cancel 走信号命令），其余 phase 一律无效。
#[test]
fn other_phases_and_non_objects_are_invalid() {
    for params in [
        json!({ "phase": "move", "drag_id": "d1" }),
        json!({ "phase": "cancel", "drag_id": "d1" }),
        json!({ "drag_id": "d1" }),
        json!({ "phase": 1 }),
        json!(["start"]),
    ] {
        let error = admit(&params, true).unwrap_err();
        assert_eq!(
            error.code,
            wire::PLUGIN_WORKSPACE_INVALID_REQUEST,
            "{params}"
        );
    }
}

#[test]
fn drag_id_must_be_a_short_token() {
    assert_eq!(
        drag_id(&json!({ "drag_id": "drag-1.a_b" })).unwrap(),
        "drag-1.a_b"
    );
    let too_long = "x".repeat(DRAG_ID_MAX_CHARS + 1);
    for params in [
        json!({}),
        json!({ "drag_id": "" }),
        json!({ "drag_id": "has space" }),
        json!({ "drag_id": "<script>" }),
        json!({ "drag_id": too_long }),
        json!({ "drag_id": 7 }),
    ] {
        let error = drag_id(&params).unwrap_err();
        assert_eq!(
            error.code,
            wire::PLUGIN_WORKSPACE_INVALID_REQUEST,
            "{params}"
        );
    }
}

/// 插件报的坐标一律删掉，主窗口只拿宿主算出的 `host_point`；别的字段（包裹草稿）原样转。
#[test]
fn plugin_coordinates_are_replaced_by_host_point() {
    let params = json!({ "phase": "end", "drag_id": "d1", "x": 9999, "y": -5, "chip": "c" });
    let stamped = with_host_point(
        params.clone(),
        Some(PluginChipDragPoint { x: 12.5, y: 40.0 }),
    );
    assert_eq!(
        stamped,
        json!({ "phase": "end", "drag_id": "d1", "chip": "c", "host_point": { "x": 12.5, "y": 40.0 } })
    );
    let missed = with_host_point(params, None);
    assert_eq!(missed["host_point"], Value::Null);
    assert!(missed.get("x").is_none() && missed.get("y").is_none());
}

/// 中继策略里单独加的那一个分支：走本模块的入口校验与时限，不核能力。
#[test]
fn relay_policy_routes_chip_drag_here() {
    use crate::plugin::window::relay_policy::{admit_method, relay_timeout};
    let start = json!({ "phase": "start", "drag_id": "d1" });
    let error = admit_method(CHAT_CHIP_DRAG_METHOD, &start, false).unwrap_err();
    assert_eq!(error.code, wire::PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED);
    assert_eq!(
        admit_method(CHAT_CHIP_DRAG_METHOD, &start, true).unwrap(),
        None
    );
    let moving = json!({ "phase": "move", "drag_id": "d1" });
    assert!(admit_method(CHAT_CHIP_DRAG_METHOD, &moving, true).is_err());
    assert_eq!(
        relay_timeout(CHAT_CHIP_DRAG_METHOD),
        CHIP_DRAG_RELAY_TIMEOUT
    );
}

/// 两条命令只开给插件窗口壳页；网页子 WebView、浏览器子 WebView 一律拒绝。
#[test]
fn commands_are_on_the_plugin_window_allowlist_only() {
    use crate::plugin::window::guard::allows;
    for command in ["plugin_chip_drag_poll", "plugin_chip_drag_signal"] {
        assert!(allows("plugin-window-1-2", command), "{command}");
        assert!(!allows("plugin-web-1-1", command), "{command}");
        assert!(!allows("browser-tab-g3-abc", command), "{command}");
    }
}

fn outcome(ok: bool, result: Option<Value>) -> PluginWindowRelayOutcome {
    PluginWindowRelayOutcome {
        ok,
        result,
        error: None,
    }
}

/// 只认 `chat.chip_drag` 的 end；start、别的方法都不算。
#[test]
fn drag_end_is_detected_by_method_and_phase() {
    let end = json!({ "phase": "end", "drag_id": "d1" });
    let start = json!({ "phase": "start", "drag_id": "d1" });
    assert!(is_drag_end(CHAT_CHIP_DRAG_METHOD, &end));
    assert!(!is_drag_end(CHAT_CHIP_DRAG_METHOD, &start));
    assert!(!is_drag_end("chat.insert_chip", &end));
}

/// start 成功也不拉主窗口：拖拽中途拉上来会盖住插件窗口。
#[test]
fn start_does_not_focus_main() {
    let start = json!({ "phase": "start", "drag_id": "d1" });
    let drag_end = is_drag_end(CHAT_CHIP_DRAG_METHOD, &start);
    let accepted = outcome(true, Some(json!({ "inserted": true })));
    assert!(!focuses_main(drag_end, &accepted));
    assert!(!focuses_main(drag_end, &outcome(true, None)));
}

/// end 没插进去（落点不在输入框、主窗口取消、应答缺字段 / 类型不对）不拉。
#[test]
fn end_without_insert_does_not_focus_main() {
    assert!(!focuses_main(
        true,
        &outcome(true, Some(json!({ "inserted": false })))
    ));
    assert!(!focuses_main(true, &outcome(true, Some(json!({})))));
    assert!(!focuses_main(
        true,
        &outcome(true, Some(json!({ "inserted": "true" })))
    ));
    assert!(!focuses_main(true, &outcome(true, None)));
}

/// 主窗口报错（`ok=false`）时即使带了 `inserted: true` 也不拉。
#[test]
fn failed_end_does_not_focus_main() {
    assert!(!focuses_main(
        true,
        &outcome(false, Some(json!({ "inserted": true })))
    ));
}

/// end 插入成功才拉主窗口。
#[test]
fn inserted_end_focuses_main() {
    let end = json!({ "phase": "end", "drag_id": "d1" });
    let drag_end = is_drag_end(CHAT_CHIP_DRAG_METHOD, &end);
    assert!(focuses_main(
        drag_end,
        &outcome(true, Some(json!({ "inserted": true })))
    ));
}

/// Release：主键还按着判为伪造（不管光标在哪），松开但不在主窗口内取消，落在主窗口内交主窗口插入。
#[test]
fn release_is_judged_by_host_button_and_cursor_only() {
    let point = PluginChipDragPoint { x: 30.0, y: 500.0 };
    assert_eq!(judge_release(true, Some(point)), ReleaseVerdict::Forged);
    assert_eq!(judge_release(true, None), ReleaseVerdict::Forged);
    assert_eq!(judge_release(false, None), ReleaseVerdict::Outside);
    assert_eq!(
        judge_release(false, Some(point)),
        ReleaseVerdict::Drop(point)
    );
}

/// 宿主代发的落点就是一条 end：主窗口走同一个 `endPluginChipDrag`，不另带包裹草稿。
#[test]
fn host_drop_is_an_end_with_host_point() {
    let params = with_host_point(
        drop_params("d1"),
        Some(PluginChipDragPoint { x: 1.0, y: 2.0 }),
    );
    assert_eq!(
        params,
        json!({ "phase": "end", "drag_id": "d1", "host_point": { "x": 1.0, "y": 2.0 } })
    );
    assert!(is_drag_end(CHAT_CHIP_DRAG_METHOD, &params));
    assert!(focuses_main(
        true,
        &outcome(true, Some(json!({ "inserted": true })))
    ));
}

/// 宿主代发的落点只在主窗口应答「已插入」时回壳页 `inserted: true`。
#[test]
fn host_drop_reports_inserted_only_on_accepted_insert() {
    let inserted = outcome(true, Some(json!({ "inserted": true })));
    assert!(drop_inserted(&inserted));
    let declined = outcome(true, Some(json!({ "inserted": false })));
    assert!(!drop_inserted(&declined));
    let failed = outcome(false, Some(json!({ "inserted": true })));
    assert!(!drop_inserted(&failed));
    assert!(!drop_inserted(&outcome(true, None)));
}

/// 信号的应答带 `inserted`，壳页据此完成插件的 `startChipDrag`。
#[test]
fn signal_result_carries_inserted() {
    let result = PluginChipDragSignalResult {
        delivered: true,
        inserted: true,
    };
    let value = serde_json::to_value(result).unwrap();
    assert_eq!(value, json!({ "delivered": true, "inserted": true }));
}

/// 必须等于主窗口的 `PLUGIN_CHIP_DRAG_MAX_MS`（20_000 ms）：跨窗口松手落在主窗口同一个会话上。
#[test]
fn host_session_cap_matches_main_window_cap() {
    assert_eq!(CHIP_DRAG_MAX_DURATION, Duration::from_millis(20_000));
}

/// end 与 Release 同时到：先结束会话的生效，后到的拿到 Missing，回 `delivered: false` 不报错；
/// 对不上的调用方仍报错。
#[test]
fn end_and_release_take_effect_once() {
    use super::session::{DragSession, SessionFault, SessionKey, SessionSlot};
    use std::time::Instant;
    let now = Instant::now();
    let mut slot = SessionSlot::default();
    slot.begin(DragSession::new("plugin-window-1", "i", "p", "d1", now));
    let key = SessionKey {
        caller_label: "plugin-window-1",
        instance_id: "i",
        drag_id: "d1",
    };
    assert!(slot.finish(key, now, CHIP_DRAG_MAX_DURATION).is_ok());
    let late = slot.finish(key, now, CHIP_DRAG_MAX_DURATION).unwrap_err();
    assert_eq!(late, SessionFault::Missing);
    assert!(settled_elsewhere(&late));
    let expired = DragSession::new("plugin-window-1", "i", "p", "d1", now);
    assert!(settled_elsewhere(&SessionFault::Expired(Box::new(expired))));
    assert!(!settled_elsewhere(&SessionFault::Mismatch));
}

#[test]
fn relay_timeout_is_shorter_than_default_and_session_cap_is_longer() {
    assert!(CHIP_DRAG_RELAY_TIMEOUT < crate::plugin::window::relay_policy::DEFAULT_RELAY_TIMEOUT);
    assert!(CHIP_DRAG_MAX_DURATION > CHIP_DRAG_RELAY_TIMEOUT);
    assert!(MOVE_MIN_INTERVAL < CHIP_DRAG_RELAY_TIMEOUT);
}
