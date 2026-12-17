//! `/status` 末尾的安全设置只读行（N8，`settings.safety`）：执行安全确认、确认卡等多久、哪些卡不限时、
//! 文件访问范围（带当前对话的单独设置）、Agent 能不能读终端日志，再加宿主现在能做哪些事与 Q-262 一句。
//!
//! 只读：终端里改不了，最后一行指向 `/settings`。宿主没列 `settings.safety` 时安全几行不画；
//! 宿主后台（sidecar）还没就绪时前三项读不到，只说一句「暂时读不到」。

use serde_json::{json, Value};

use super::label;
use crate::app::App;
use crate::i18n::t;
use crate::protocol::{host_info, methods};

/// 卡片种类（`src/entities/chat/cardTimeouts.ts`）→ 显示名的语言键；不认识的原样显示。
const CATEGORY_LABELS: [(&str, &str); 9] = [
    ("file_edit", "tui:status.safety.category.fileEdit"),
    ("shell", "tui:status.safety.category.shell"),
    ("skill_script", "tui:status.safety.category.skillScript"),
    ("install", "tui:status.safety.category.install"),
    ("memory", "tui:status.safety.category.memory"),
    ("rule_proposal", "tui:status.safety.category.ruleProposal"),
    ("browser", "tui:status.safety.category.browser"),
    ("ask_user", "tui:status.safety.category.askUser"),
    ("other", "tui:status.safety.category.other"),
];
/// 访问范围取值 → 语言键。
const SCOPE_LABELS: [(&str, &str); 2] = [
    ("restricted", "tui:status.safety.scope.restricted"),
    ("full", "tui:status.safety.scope.full"),
];
/// 生效值来源 → 语言键。
const SOURCE_LABELS: [(&str, &str); 3] = [
    ("global", "tui:status.safety.source.global"),
    ("thread", "tui:status.safety.source.thread"),
    ("unavailable", "tui:status.safety.source.unavailable"),
];

fn on_off(value: bool) -> String {
    t(if value {
        "tui:status.safety.on"
    } else {
        "tui:status.safety.off"
    })
}

/// `settings.safety` 的应答 → 要显示的行（纯函数）。
pub(super) fn safety_lines(reply: &Value) -> Vec<String> {
    let mut lines = Vec::new();
    match (
        reply["confirmation_enabled"].as_bool(),
        reply["approval_timeout_seconds"].as_u64(),
    ) {
        (Some(enabled), Some(seconds)) => lines.push(t!(
            "tui:status.safety.confirm",
            state = on_off(enabled),
            seconds = seconds
        )),
        (Some(enabled), None) => {
            lines.push(t!("tui:status.safety.confirmOnly", state = on_off(enabled)))
        }
        _ => lines.push(t("tui:status.safety.unreadable")),
    }
    if let Some(list) = reply["untimed_card_categories"].as_array() {
        let names: Vec<String> = list
            .iter()
            .filter_map(Value::as_str)
            .map(|raw| label(&CATEGORY_LABELS, raw))
            .collect();
        lines.push(if names.is_empty() {
            t("tui:status.safety.untimedNone")
        } else {
            t!(
                "tui:status.safety.untimed",
                list = names.join(&t("tui:settings.commandSeparator"))
            )
        });
    }
    let scope = &reply["access_scope"];
    if let Some(effective) = scope["effective"].as_str() {
        lines.push(t!(
            "tui:status.safety.scope",
            scope = label(&SCOPE_LABELS, effective),
            source = label(&SOURCE_LABELS, scope["source"].as_str().unwrap_or_default())
        ));
    }
    if let Some(readable) = reply["terminal_logs_readable"].as_bool() {
        lines.push(t!(
            "tui:status.safety.terminalLogs",
            state = on_off(readable)
        ));
    }
    lines
}

impl App {
    /// `/status` 最后几行：安全设置（宿主列了才画）、宿主现在能做哪些事、Q-262 一句。
    pub(in crate::commands) fn status_safety(&mut self) {
        if self.host.lists(host_info::SETTINGS_SAFETY) {
            let params = match &self.thread {
                Some(thread) => json!({ "thread_id": thread.id }),
                None => json!({}),
            };
            // 查不到（老宿主、宿主还没准备好）就不画，不打扰 `/status`。
            if let Ok(reply) = self.call(methods::SETTINGS_SAFETY, params) {
                for line in safety_lines(&reply) {
                    self.notice(line);
                }
                self.notice(t("tui:status.safety.readOnly"));
            }
        }
        for line in self.host_now_lines() {
            self.notice(line);
        }
    }
}
