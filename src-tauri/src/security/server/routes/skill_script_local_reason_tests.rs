use axum::Json;

use super::super::{route_error, GatewayError};
use super::with_reason;
use crate::security::skill_script::SkillScriptError;

const REASON: &str = "SBX_BWRAP_NOT_FOUND";
const PROCESSED: u64 = 7;
/// 「沙箱不可用」在 Linux 上不可重试，别的平台可重试（`route_error`）。
const UNAVAILABLE_RETRYABLE: bool = !cfg!(target_os = "linux");

fn text(body: &GatewayError) -> String {
    serde_json::to_string(body).expect("serialize error body")
}

/// 加 `reason` 字段之前「沙箱不可用」的返回体，一个字节都不能变。
fn unavailable_body_before_reason_existed() -> String {
    format!(
        "{{\"code\":\"SKILL_SCRIPT_SANDBOX_UNAVAILABLE\",\
         \"message\":\"The OS sandbox is unavailable\",\
         \"retryable\":{UNAVAILABLE_RETRYABLE}}}"
    )
}

/// 所有平台都编：没有原因时，返回体和加这个字段之前逐字节一样，企业 Skill 那条路（`route_error`）也一样。
#[test]
fn body_without_a_reason_is_byte_for_byte_the_old_one() {
    let expected = unavailable_body_before_reason_existed();
    let (_, Json(shared)) = route_error(SkillScriptError::SandboxUnavailable);
    assert_eq!(text(&shared), expected);
    let (_, Json(local)) = with_reason(SkillScriptError::SandboxUnavailable, None);
    assert_eq!(text(&local), expected);
}

#[test]
fn reason_goes_at_the_end_of_the_sandbox_unavailable_body() {
    let (status, Json(body)) = with_reason(SkillScriptError::SandboxUnavailable, Some(REASON));
    let (expected_status, _) = route_error(SkillScriptError::SandboxUnavailable);
    assert_eq!(status, expected_status);
    assert_eq!(body.retryable, UNAVAILABLE_RETRYABLE);
    let old = unavailable_body_before_reason_existed();
    let expected = format!("{},\"reason\":\"{REASON}\"}}", old.trim_end_matches('}'));
    assert_eq!(text(&body), expected);
}

/// 别的码就算宿主手里记着原因也不带。
#[test]
fn other_codes_never_carry_a_reason() {
    let cases: [fn() -> SkillScriptError; 3] = [
        || SkillScriptError::WorkspaceUnavailable,
        || SkillScriptError::Timeout,
        || SkillScriptError::SandboxPreparing {
            processed: PROCESSED,
        },
    ];
    for make in cases {
        let (status, Json(body)) = with_reason(make(), Some(REASON));
        let (expected_status, Json(expected)) = route_error(make());
        assert_eq!(status, expected_status);
        assert!(body.reason.is_none());
        assert_eq!(text(&body), text(&expected));
    }
}

#[cfg(not(target_os = "linux"))]
#[test]
fn off_linux_the_local_path_never_adds_a_reason() {
    super::forget_earlier_reason();
    let (_, Json(body)) = super::local_route_error(SkillScriptError::SandboxUnavailable);
    assert!(body.reason.is_none());
    assert_eq!(text(&body), unavailable_body_before_reason_existed());
}

#[cfg(target_os = "linux")]
mod linux {
    use axum::Json;

    use super::super::{forget_earlier_reason, local_route_error};
    use super::text;
    use crate::security::sandbox::linux_unavailable_reason::record_launcher_missing_for_test;
    use crate::security::skill_script::SkillScriptError;

    const LAUNCHER_MISSING: &str = "LAUNCHER_MISSING";
    /// 宿主那个槽整个进程共用，走正式入口的别的用例也会碰；多试几次，有一次对上就算。
    const SHARED_SLOT_ATTEMPTS: usize = 200;

    #[test]
    fn recorded_reason_reaches_the_local_body_and_is_forgotten_for_the_next_call() {
        let seen = (0..SHARED_SLOT_ATTEMPTS).any(|_| {
            record_launcher_missing_for_test();
            let (_, Json(body)) = local_route_error(SkillScriptError::SandboxUnavailable);
            let carried = body.reason == Some(LAUNCHER_MISSING)
                && text(&body).ends_with("\"reason\":\"LAUNCHER_MISSING\"}");
            forget_earlier_reason();
            let (_, Json(next)) = local_route_error(SkillScriptError::SandboxUnavailable);
            carried && next.reason.is_none()
        });
        assert!(seen);
    }

    /// 记着原因时，别的码照样不带。
    #[test]
    fn recorded_reason_is_not_attached_to_other_codes() {
        record_launcher_missing_for_test();
        let (_, Json(body)) = local_route_error(SkillScriptError::WorkspaceUnavailable);
        assert!(body.reason.is_none());
    }
}
