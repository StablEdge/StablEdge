use super::{availability_reason, is_expected_unavailable, WindowBackdropStatus, EFFECT_NONE};
use crate::commands::window_backdrop_style::REASON_STYLE_SOLID;

/// 系统前提不满足时**不清背板**，只把结果改成 `applied=false` + 前提码：
/// 0.4.1 曾在这里 clear 掉 Acrylic，用户"关闭透明效果"后窗口只剩 50% 半透明层，
/// 反而直接透出桌面。
#[test]
fn blocked_environment_downgrades_a_successful_apply_to_unavailable() {
    let status = WindowBackdropStatus::applied("acrylic").gated_by(Some("transparency_disabled"));
    assert!(!status.applied);
    assert_eq!(status.effect, EFFECT_NONE);
    assert_eq!(status.reason.as_deref(), Some("transparency_disabled"));
}

#[test]
fn gate_keeps_native_failure_detail_and_passes_open_environment_through() {
    let failed = WindowBackdropStatus::unavailable("apply_failed", Some("0x80070057".into()))
        .gated_by(Some("high_contrast"));
    assert_eq!(failed.reason.as_deref(), Some("apply_failed"));
    assert_eq!(failed.detail.as_deref(), Some("0x80070057"));

    let open = WindowBackdropStatus::applied("mica").gated_by(None);
    assert!(open.applied);
    assert_eq!(open.effect, "mica");
}

#[test]
fn accessibility_and_session_reasons_have_stable_priority() {
    assert_eq!(
        availability_reason(Some(false), Some(true), true),
        Some("high_contrast")
    );
    assert_eq!(
        availability_reason(Some(false), Some(false), true),
        Some("transparency_disabled")
    );
    assert_eq!(
        availability_reason(Some(true), Some(false), true),
        Some("remote_session")
    );
    assert_eq!(availability_reason(None, None, false), None);
}

/// 纯色是用户选择，不是故障：trace 按正常态记 info，不刷 warn。
#[test]
fn style_solid_and_suppressed_are_traced_as_expected_states() {
    let solid = WindowBackdropStatus::unavailable(REASON_STYLE_SOLID, None);
    assert!(!solid.applied);
    assert_eq!(solid.effect, EFFECT_NONE);
    assert!(is_expected_unavailable(&solid));
    assert!(is_expected_unavailable(&WindowBackdropStatus::unavailable(
        "suppressed",
        None
    )));
    assert!(!is_expected_unavailable(
        &WindowBackdropStatus::unavailable("apply_failed", None)
    ));
}

/// macOS（保护清单 §37）：背板层只显隐不摘除——已有同种层就复用第一个（其余隐藏），
/// 没有才新建，所以切档位、明暗来回切都不会再建出第二层。
#[cfg(target_os = "macos")]
#[test]
fn mac_reuses_first_existing_layer_of_the_wanted_kind() {
    use crate::commands::window_glass::{pick_layer, MacLayer::*};

    assert_eq!(pick_layer(Glass, &[]), None);
    assert_eq!(pick_layer(Vibrancy, &[]), None);
    assert_eq!(pick_layer(Glass, &[Vibrancy]), None);
    assert_eq!(pick_layer(Vibrancy, &[Glass]), None);
    assert_eq!(pick_layer(Vibrancy, &[Vibrancy]), Some(0));
    assert_eq!(pick_layer(Glass, &[Vibrancy, Glass]), Some(1));
    assert_eq!(pick_layer(Vibrancy, &[Glass, Vibrancy, Vibrancy]), Some(1));
}
