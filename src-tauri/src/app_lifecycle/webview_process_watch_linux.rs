//! Linux 薄层：工作区窗口的网页进程没了（WebKitGTK `web-process-terminated`）时，按
//! `app_lifecycle::renderer_crash` 判定重载还是放弃。
//!
//! 不接的话：网页进程被系统杀掉（内存紧张时常见）或自己崩了以后，窗口停在最后一帧，点不动也关不掉。
//! WebKitGTK 没有 WebView2 那种「浏览器进程退出」和「无响应」事件，这里只有网页进程退出一类；
//! 网页进程没了以后视图还在，重新加载会另起一个网页进程。
//!
//! 信号经 glib 按名字接，不直接依赖 webkit2gtk 这个库；退出原因读信号参数里的枚举短名。

use std::cell::RefCell;
use std::time::Instant;

use gtk::glib;
use gtk::prelude::*;
use tauri::{AppHandle, Manager, Runtime, Webview};

use crate::app_lifecycle::renderer_crash::{
    reload_detail, CrashDecision, CrashTracker, RendererFailure, CRASH_RELOAD_REASON,
};
use crate::app_lifecycle::renderer_crash_notice::give_up;
use crate::crash::{record_event, ExitReason};

const LOG_TARGET: &str = "stabledge::webview_process_watch";
/// `WebKitWebView::web-process-terminated(view, reason)`。
const TERMINATED_SIGNAL: &str = "web-process-terminated";
const SIGNAL_ARG_REASON: usize = 1;
/// `WebKitWebProcessTerminationReason` 里「调用方主动结束」的短名：不是崩溃，不处理。
const REASON_TERMINATED_BY_API: &str = "terminated-by-api";
/// 读不出原因时记的名字（仍按进程退出处理）。
const REASON_UNKNOWN: &str = "unknown";
/// 事件名前缀，后面接原因短名（下划线写法），如 `web_process_terminated_crashed`。
const KIND_PREFIX: &str = "web_process_terminated";

pub(super) fn watch<R: Runtime>(webview: &Webview<R>) {
    let label = webview.label().to_owned();
    let handler_label = label.clone();
    let app = webview.app_handle().clone();
    let scheduled = webview.with_webview(move |platform| {
        // 这段在 GTK 主线程上跑，信号也只在主线程发：判定状态放在处理函数自己手里即可。
        let tracker = RefCell::new(CrashTracker::default());
        platform
            .inner()
            .connect_local(TERMINATED_SIGNAL, false, move |values| {
                on_terminated(&tracker, &app, &handler_label, &reason_of(values));
                None
            });
    });
    if let Err(error) = scheduled {
        tracing::warn!(target: LOG_TARGET, webview = %label, %error, "schedule process watch failed");
    }
}

/// 信号第二个参数是枚举，取它的短名（`crashed` / `exceeded-memory-limit` / `terminated-by-api`）。
fn reason_of(values: &[glib::Value]) -> String {
    values
        .get(SIGNAL_ARG_REASON)
        .and_then(glib::EnumValue::from_value)
        .map(|(_class, value)| value.nick().to_owned())
        .unwrap_or_else(|| REASON_UNKNOWN.to_owned())
}

/// 记一条界面进程失败事件，再按判定重载或放弃；重载发不出去也算放弃。
fn on_terminated<R: Runtime>(
    tracker: &RefCell<CrashTracker>,
    app: &AppHandle<R>,
    label: &str,
    reason: &str,
) {
    let kind = kind_name(reason);
    let detail = format!("{kind} {label}");
    tracing::error!(target: LOG_TARGET, %detail, "webview process failed");
    record_event(ExitReason::RendererCrash, Some(&detail));
    // 重载不会在这次信号里同步再发一次退出；真重入了就当这次不处理，不 panic。
    let decision = match tracker.try_borrow_mut() {
        Ok(mut tracker) => tracker.observe(label, failure_of(reason), Instant::now()),
        Err(_) => CrashDecision::Ignore,
    };
    match decision {
        CrashDecision::Ignore => {}
        CrashDecision::Reload => {
            if !reload(app, label) {
                give_up(app, &kind, label);
            }
        }
        CrashDecision::GiveUp => give_up(app, &kind, label),
    }
}

/// 记一条重载事件并发起重新加载；返回是否发出去了。
fn reload<R: Runtime>(app: &AppHandle<R>, label: &str) -> bool {
    let Some(webview) = app.get_webview(label) else {
        tracing::warn!(target: LOG_TARGET, webview = %label, "auto-reload skipped: webview gone");
        return false;
    };
    let detail = reload_detail(label);
    tracing::error!(target: LOG_TARGET, %detail, "auto-reloading webview");
    record_event(CRASH_RELOAD_REASON, Some(&detail));
    match webview.reload() {
        Ok(()) => true,
        Err(error) => {
            tracing::warn!(target: LOG_TARGET, webview = %label, %error, "auto-reload failed");
            false
        }
    }
}

/// 退出原因映射到平台无关的类别：主动结束的不处理，其余（崩溃、超内存、读不出）都按网页进程退出。
fn failure_of(reason: &str) -> RendererFailure {
    if reason == REASON_TERMINATED_BY_API {
        RendererFailure::Other
    } else {
        RendererFailure::RendererExited
    }
}

/// 落进日志和 exit-history 的事件名。
fn kind_name(reason: &str) -> String {
    format!("{KIND_PREFIX}_{}", reason.replace('-', "_"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crash_and_memory_limit_count_as_renderer_exit() {
        assert_eq!(failure_of("crashed"), RendererFailure::RendererExited);
        assert_eq!(
            failure_of("exceeded-memory-limit"),
            RendererFailure::RendererExited
        );
        assert_eq!(failure_of(REASON_UNKNOWN), RendererFailure::RendererExited);
    }

    #[test]
    fn deliberate_termination_is_left_alone() {
        assert_eq!(failure_of(REASON_TERMINATED_BY_API), RendererFailure::Other);
    }

    #[test]
    fn kind_names_are_stable() {
        assert_eq!(kind_name("crashed"), "web_process_terminated_crashed");
        assert_eq!(
            kind_name("exceeded-memory-limit"),
            "web_process_terminated_exceeded_memory_limit"
        );
    }

    #[test]
    fn a_value_that_is_not_an_enum_reads_as_unknown() {
        assert_eq!(reason_of(&[]), REASON_UNKNOWN);
        assert_eq!(reason_of(&[1i32.to_value(), 2i32.to_value()]), REASON_UNKNOWN);
    }
}
