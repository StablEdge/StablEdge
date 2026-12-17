//! `/diag`（中文别名在语言包）：上次退出情况（`diag.last_exit`）；`/diag bundle` 让宿主在本机写一个
//! 日志包（`diag.log_bundle`，放在宿主日志目录下的 `bundles`）。宿主没列这两项能力时只说一句「请升级」。
//!
//! 不在终端里显示调用栈、panic 位置这些细节（宿主也不给）；要细节就打日志包交给支持人员。

use std::time::Duration;

use serde_json::{json, Value};

use crate::app::App;
use crate::credential_store::CredentialStore;
use crate::i18n::t;
use crate::msg::RemoteError;
use crate::protocol::{codes, host_info, methods};

/// `/diag bundle`：打日志包。
pub(super) const BUNDLE_ARG: &str = "bundle";
/// 写日志包最多等多久：宿主最多收 32 MiB 日志再压缩，慢盘上也够。
const BUNDLE_TIMEOUT: Duration = Duration::from_secs(90);
/// 退出时刻的显示格式（本地时间）。
const TIME_FORMAT: &str = "%m-%d %H:%M";

/// 宿主 `system_store` 的取值（`unknown` 与不认识的都不说）。
const SYSTEM_STORE_AVAILABLE: &str = "available";
const SYSTEM_STORE_UNAVAILABLE: &str = "unavailable";
const CREDENTIAL_STORE_FIELD: &str = "credential_store";

/// 退出原因（宿主 `crash::ExitReason` 的 snake_case）→ 显示名的语言键；不认识的原样显示。
const REASON_LABELS: [(&str, &str); 10] = [
    ("normal", "tui:diag.reason.normal"),
    ("user_exit", "tui:diag.reason.userExit"),
    ("tray_exit", "tui:diag.reason.trayExit"),
    ("relaunch", "tui:diag.reason.relaunch"),
    ("update_restart", "tui:diag.reason.updateRestart"),
    ("panic", "tui:diag.reason.panic"),
    ("unclean", "tui:diag.reason.unclean"),
    ("webview_reload", "tui:diag.reason.webviewReload"),
    ("renderer_crash", "tui:diag.reason.rendererCrash"),
    ("renderer_stall", "tui:diag.reason.rendererStall"),
];

fn reason_label(raw: &str) -> String {
    super::label(&REASON_LABELS, raw)
}

/// 本地时刻；解析不了就原样显示。
fn when(at: &Value) -> String {
    crate::clock::parse(at).map_or_else(
        || at.as_str().unwrap_or_default().to_owned(),
        |at| at.format(TIME_FORMAT).to_string(),
    )
}

/// `diag.last_exit` 的应答 → (要显示的行, 上次是不是异常退出)（纯函数）。
pub(super) fn last_exit_lines(reply: &Value) -> (Vec<String>, bool) {
    let previous = &reply["previous"];
    let mut lines = vec![if previous.is_object() {
        t!(
            "tui:diag.lastExit",
            reason = reason_label(previous["reason"].as_str().unwrap_or_default()),
            at = when(&previous["at"]),
            version = previous["version"].as_str().unwrap_or_default()
        )
    } else {
        t("tui:diag.noRecord")
    }];
    let incidents = reply["incidents"].as_array().map_or(&[][..], Vec::as_slice);
    if !incidents.is_empty() {
        let mut reasons: Vec<String> = Vec::new();
        for incident in incidents {
            let label = reason_label(incident["reason"].as_str().unwrap_or_default());
            if !reasons.contains(&label) {
                reasons.push(label);
            }
        }
        lines.push(t!(
            "tui:diag.incidents",
            count = incidents.len(),
            reasons = reasons.join(&t("tui:settings.commandSeparator"))
        ));
    }
    (lines, reply["abnormal"].as_bool() == Some(true))
}

/// 凭据库那一行（纯函数）→ (文案, 是不是问题)。`system_store` 是宿主报的值（老宿主没有为 `None`），
/// `store` 是凭据存放处。改存本机文件也是系统凭据库不可用（凭据还存得下，只是在文件里）；
/// `verbose`（`/diag`）时可用也说一句。不点名是哪一种凭据库。
pub(super) fn keyring_line(
    system_store: Option<&str>,
    store: &CredentialStore,
    verbose: bool,
) -> Option<(String, bool)> {
    if store.file_path().is_some() {
        return Some((t("tui:keyring.fileFallback"), true));
    }
    match system_store {
        Some(SYSTEM_STORE_UNAVAILABLE) => Some((t("tui:keyring.unavailable"), true)),
        Some(SYSTEM_STORE_AVAILABLE) if verbose => Some((t("tui:keyring.available"), false)),
        _ => None,
    }
}

/// 应答里的凭据库状态；应答里没有 `credential_store`（老宿主、没问到）时用登录态里的。
pub(super) fn reply_keyring_line(
    reply: &Value,
    local: &CredentialStore,
    verbose: bool,
) -> Option<(String, bool)> {
    let store = if reply.get(CREDENTIAL_STORE_FIELD).is_some() {
        CredentialStore::parse(reply)
    } else {
        local.clone()
    };
    keyring_line(reply["system_store"].as_str(), &store, verbose)
}

// `diag.log_bundle` 的应答 → 一行（与 `stabledge-tui --log-bundle` 同一份）。
pub(super) use crate::bridge::log_bundle::bundle_text;

impl App {
    pub(super) fn diag_command(&mut self, args: &str) {
        if args.eq_ignore_ascii_case(BUNDLE_ARG) {
            return self.diag_bundle();
        }
        if !args.is_empty() {
            return self.flash(t("tui:diag.usage"));
        }
        if !self.host.lists(host_info::DIAG_LAST_EXIT) {
            return self.notice(t("tui:diag.unsupported"));
        }
        match self.call(methods::DIAG_LAST_EXIT, json!({})) {
            Ok(reply) => {
                let (lines, abnormal) = last_exit_lines(&reply);
                for line in lines {
                    self.notice(line);
                }
                if abnormal {
                    self.warn(t("tui:diag.abnormal"));
                }
                let keyring = reply_keyring_line(&reply, &self.credential_store, true);
                self.keyring_notice(keyring);
            }
            Err(error) => return self.diag_failed(&error),
        }
        self.notice(t("tui:diag.bundleHint"));
    }

    fn diag_bundle(&mut self) {
        if !self.host.lists(host_info::DIAG_LOG_BUNDLE) {
            return self.notice(t("tui:diag.unsupported"));
        }
        self.notice(t("tui:diag.bundling"));
        match self.call_within(methods::DIAG_LOG_BUNDLE, json!({}), Some(BUNDLE_TIMEOUT)) {
            Ok(reply) => self.notice(bundle_text(&reply)),
            Err(error) => self.diag_failed(&error),
        }
    }

    /// `/settings` 里的凭据库一行：宿主列了 `diag.last_exit` 就现问一次，否则（或问不到）看登录态里的存放处。
    pub(super) fn keyring_now(&mut self) -> Option<(String, bool)> {
        let reply = if self.host.lists(host_info::DIAG_LAST_EXIT) {
            self.call(methods::DIAG_LAST_EXIT, json!({})).ok()
        } else {
            None
        };
        reply_keyring_line(&reply.unwrap_or(Value::Null), &self.credential_store, false)
    }

    /// 有问题的走警告样式，可用走普通提示。
    pub(super) fn keyring_notice(&mut self, line: Option<(String, bool)>) {
        match line {
            Some((text, true)) => self.warn(text),
            Some((text, false)) => self.notice(text),
            None => {}
        }
    }

    /// 老宿主不认这个方法时当作不支持；其余失败照常报。
    fn diag_failed(&mut self, error: &RemoteError) {
        if error.code == codes::UNKNOWN_METHOD {
            self.notice(t("tui:diag.unsupported"));
        } else {
            self.fail(error);
        }
    }
}
