//! 本地 Skill 脚本那条路的错误返回：Linux 上沙箱不可用时，在返回体里多带一个原因码（`reason`）。
//!
//! 「沙箱不可用」对外只有一个码，模型和用户分不出是没装 bubblewrap、AppArmor 没放行还是别的。宿主其实
//! 知道原因（`security/sandbox/linux_unavailable_reason.rs`），这里把它带出去，Sidecar 查表换成一句怎么修
//! 的话；码还是原来那个，不加新的。
//!
//! - 只有本地 Skill 的 `execute` 经这里。企业 Skill 那条路照旧用 `route_error`，返回体和原来一样。
//! - 只有「沙箱不可用」才带；别的码就算宿主手里记着原因也不带。
//! - 别的平台宿主不记原因，这里什么都不加，返回体和原来逐字节一样。

use axum::{http::StatusCode, Json};

use super::{route_error, GatewayError};
use crate::security::skill_script::SkillScriptError;

/// 开始处理一次本地调用前调：忘掉之前记下的原因，后面读到的就只会是这次调用期间记下的。
pub(super) fn forget_earlier_reason() {
    #[cfg(target_os = "linux")]
    {
        crate::security::sandbox::linux_unavailable_reason::forget();
    }
}

/// 本地调用的错误返回。和 [`route_error`] 只差一处：码是「沙箱不可用」、宿主又记着原因时带上 `reason`。
pub(super) fn local_route_error(error: SkillScriptError) -> (StatusCode, Json<GatewayError>) {
    with_reason(error, recorded_reason())
}

/// 原因由参数给，测试里直接传。
fn with_reason(
    error: SkillScriptError,
    reason: Option<&'static str>,
) -> (StatusCode, Json<GatewayError>) {
    let unavailable = matches!(error, SkillScriptError::SandboxUnavailable);
    let (status, Json(mut body)) = route_error(error);
    if unavailable {
        body.reason = reason;
    }
    (status, Json(body))
}

#[cfg(target_os = "linux")]
fn recorded_reason() -> Option<&'static str> {
    crate::security::sandbox::linux_unavailable_reason::current()
}

#[cfg(not(target_os = "linux"))]
fn recorded_reason() -> Option<&'static str> {
    None
}

#[cfg(test)]
#[path = "skill_script_local_reason_tests.rs"]
mod tests;
