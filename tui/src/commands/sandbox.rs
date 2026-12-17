//! `/status` 末尾的几行：沙箱状态（`sandbox.status`）和「更新通道不可用」（对齐稿 v2 9.2 第 3、4 条，9.3）。
//!
//! - 普通 `/status` 只读宿主的缓存，立刻返回；`/status sandbox` 带 `refresh: true` 真探一次，
//!   宿主那边最多 30 秒，这里最多等 [`REFRESH_TIMEOUT`]，等的时候按键不响应。不在后台自动刷新。
//! - 没检查过（`unchecked`）时说怎么检查；检查过的带相对检查时间（[`age_text`]），解析不了就不带。
//! - `system = not_applicable`（Windows 恒为此值）不画；旧宿主不认这个方法时也不画。
//! - 原因码是开放集合，一律原样显示；文案不说「已启用」这类保证（报告不是开关）。

use std::time::Duration;

use chrono::{DateTime, Local};
use serde_json::{json, Value};

#[path = "sandbox_fix.rs"]
mod fix;

use crate::app::App;
use crate::i18n::t;
use crate::msg::{RemoteError, TIMED_OUT};
use crate::protocol::{codes, methods};
use fix::apparmor_fix;

/// `/status sandbox`：立即检查。
pub const SANDBOX_ARG: &str = "sandbox";
/// 宿主那边检查的上限（桥上的具名常量，只用于提示）。
const HOST_REFRESH_SECONDS: u64 = 30;
/// 客户端最多等多久：比宿主多 5 秒，保证收到的是宿主自己的超时结果。
const REFRESH_TIMEOUT: Duration = Duration::from_secs(HOST_REFRESH_SECONDS + 5);
const STATE_UNCHECKED: &str = "unchecked";
const SYSTEM_NOT_APPLICABLE: &str = "not_applicable";
const SYSTEM_UNVERIFIED: &str = "unverified";
const MINUTE: i64 = 60;
const HOUR: i64 = 60 * MINUTE;
const DAY: i64 = 24 * HOUR;

/// 检查时间离现在多久（「（3 分钟前检查）」，超过一天写日期）；`checked_at` 缺失或解析不了为 `None`。
pub(crate) fn age_text(checked_at: &Value, now: DateTime<Local>) -> Option<String> {
    let at = crate::clock::parse(checked_at)?;
    let seconds = (now - at).num_seconds().max(0);
    Some(match seconds {
        s if s < MINUTE => t("tui:sandbox.age.justNow"),
        s if s < HOUR => t!("tui:sandbox.age.minutes", count = s / MINUTE),
        s if s < DAY => t!("tui:sandbox.age.hours", count = s / HOUR),
        _ => t!("tui:sandbox.age.date", date = at.format("%m-%d %H:%M")),
    })
}

/// `sandbox.status` 的应答 → 要显示的行（纯函数）；不该画时为空。
pub(crate) fn status_lines(reply: &Value, now: DateTime<Local>) -> Vec<String> {
    if reply["state"].as_str() == Some(STATE_UNCHECKED) {
        return vec![t("tui:sandbox.unchecked")];
    }
    let report = &reply["report"];
    let system = report["system"].as_str().unwrap_or_default();
    if !report.is_object() || system == SYSTEM_NOT_APPLICABLE {
        return Vec::new();
    }
    let age = age_text(&reply["checked_at"], now).unwrap_or_default();
    if report["usable"].as_bool() == Some(true) {
        let key = if system == SYSTEM_UNVERIFIED {
            "tui:sandbox.passedUnverified"
        } else {
            "tui:sandbox.passed"
        };
        return vec![t!(key, age = age)];
    }
    let reason = report["reason"].as_str().unwrap_or_default();
    let mut lines = vec![t!("tui:sandbox.failed", reason = reason, age = age)];
    let advice = report["apparmor"]["advice"].as_str().unwrap_or_default();
    if let Some(fix) = apparmor_fix(advice) {
        lines.push(t(fix.text_key));
        lines.extend(
            fix.commands
                .into_iter()
                .map(|command| format!("  {command}")),
        );
    }
    lines
}

/// 查询失败 → 要显示的行：旧宿主不认这个方法时不画；只读缓存时别的失败也不画（不打扰 `/status`）。
pub(crate) fn error_lines(error: &RemoteError, refresh: bool) -> Vec<String> {
    match error.code.as_str() {
        codes::UNKNOWN_METHOD => Vec::new(),
        TIMED_OUT => vec![t("tui:sandbox.timeout")],
        _ if refresh => vec![t!("tui:sandbox.queryFailed", error = error)],
        _ => Vec::new(),
    }
}

impl App {
    /// `/status` 在账号那一行之后补的几行。`args` 是 `sandbox` 时先真探一次沙箱。
    pub(super) fn status_extras(&mut self, args: &str) {
        let refresh = args.eq_ignore_ascii_case(SANDBOX_ARG);
        if self.host.update_unavailable {
            self.notice(t(crate::update::UNAVAILABLE_TEXT));
        }
        if refresh {
            self.notice(t!("tui:sandbox.checking", seconds = HOST_REFRESH_SECONDS));
        }
        let params = if refresh {
            json!({"refresh": true})
        } else {
            json!({})
        };
        let lines = match self.call_within(methods::SANDBOX_STATUS, params, Some(REFRESH_TIMEOUT)) {
            Ok(reply) => status_lines(&reply, Local::now()),
            Err(error) => error_lines(&error, refresh),
        };
        for line in lines {
            self.notice(line);
        }
        self.status_safety();
    }
}

#[cfg(test)]
#[path = "sandbox_tests.rs"]
mod tests;
