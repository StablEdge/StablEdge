//! 组件状态怎么来（对齐稿 v0.1 §9.2「状态 / 重试」）。
//!
//! 不再有核心进程要拉起和监管：sidecar 在 `ready` 握手里带上 MH 组件的初始化结果（StartReport），
//! 界面「重试」走 `me.core.reinit` 只重新初始化组件。sidecar 本身的重启、退出由桌面的管道层
//! 通知这里，状态照旧经 `me_core_status_changed` 广播。
//!
//! StartReport 的形状（和 MH 对齐中）：成功 `{ok: true, version}`；失败 `{ok: false, code, message}`，
//! `code` 沿用原来的稳定码（如 `ME_CORE_DB_TOO_NEW`）。

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use serde_json::{json, Value};

use super::channel::{self, METHOD_CORE_REINIT};
use super::status;
use super::types::CoreStatus;

/// 组件初始化要打开数据库、跑迁移，冷启动还要 import SDK。
const REINIT_TIMEOUT: Duration = Duration::from_secs(60);
const ERR_BAD_REPORT: &str = "ME_CORE_BAD_START_REPORT";

/// 组件每成功初始化一次加一（sidecar 重启、reinit 都算）。
static GENERATION: AtomicU64 = AtomicU64::new(0);

fn from_report(report: &Value) -> CoreStatus {
    let text = |key: &str| report.get(key).and_then(Value::as_str).map(str::to_owned);
    match report.get("ok").and_then(Value::as_bool) {
        Some(true) => CoreStatus::Ready {
            version: text("version").unwrap_or_default(),
            generation: GENERATION.fetch_add(1, Ordering::Relaxed) + 1,
        },
        Some(false) => CoreStatus::Failed {
            code: text("code").unwrap_or_else(|| ERR_BAD_REPORT.to_owned()),
            message: text("message").unwrap_or_default(),
        },
        None => CoreStatus::Failed {
            code: ERR_BAD_REPORT.to_owned(),
            message: String::new(),
        },
    }
}

/// sidecar 握手完成（`pipe_link` 在 `ready` 或 `component.ready` 时调用），带上组件的初始化结果。
pub(crate) fn on_ready(report: &Value) {
    status::set(from_report(report));
}

/// 组件 start 超过管道的启动等待还没跑完：先报「启动中」，跑完再由 `on_ready` 补上。
pub(crate) fn on_starting() {
    status::set(CoreStatus::Starting);
}

/// sidecar 正在按重启预算重启（管道层调用）。
pub(crate) fn on_sidecar_restarting(attempt: usize) {
    channel::clear();
    status::set(CoreStatus::Restarting { attempt });
}

/// 这一代 sidecar 的管道断了（管道层调用）；`code` 用管道层的稳定码。会自动重启时随后还有
/// `on_sidecar_restarting`。
pub(crate) fn on_sidecar_stopped(code: &str, message: &str) {
    channel::clear();
    status::set(CoreStatus::Failed {
        code: code.to_owned(),
        message: message.to_owned(),
    });
}

/// 界面「重试」：组件重新初始化。管道没接上时什么都不做（sidecar 自己的重启会带来新状态）。
pub(super) async fn reinit() {
    if !channel::is_ready() {
        return;
    }
    status::set(CoreStatus::Starting);
    let next = match channel::call(METHOD_CORE_REINIT, json!({}), None, REINIT_TIMEOUT).await {
        Ok(report) => from_report(&report),
        Err(error) => CoreStatus::Failed {
            code: error.code,
            message: error.message,
        },
    };
    status::set(next);
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::super::channel::testing::{ScriptedChannel, SERIAL};
    use super::*;

    #[test]
    fn reports_map_to_states() {
        let ready = from_report(&json!({"ok": true, "version": "mh-1"}));
        assert!(
            matches!(ready, CoreStatus::Ready { ref version, generation } if version == "mh-1" && generation > 0)
        );
        assert_eq!(
            from_report(&json!({"ok": false, "code": "ME_CORE_DB_TOO_NEW", "message": "m"})),
            CoreStatus::Failed {
                code: "ME_CORE_DB_TOO_NEW".into(),
                message: "m".into()
            }
        );
        assert_eq!(
            from_report(&json!("garbage")),
            CoreStatus::Failed {
                code: ERR_BAD_REPORT.into(),
                message: String::new()
            }
        );
    }

    #[tokio::test]
    async fn reinit_sets_the_reported_state() {
        let _serial = SERIAL.lock().await;
        channel::clear();
        reinit().await; // 没接上：不动状态、不报错。
        channel::install(Arc::new(
            ScriptedChannel::new().on(METHOD_CORE_REINIT, |_| {
                Ok(json!({"ok": true, "version": "v"}))
            }),
        ));
        reinit().await;
        assert!(matches!(status::current(), CoreStatus::Ready { .. }));
        on_sidecar_restarting(1);
        assert_eq!(status::current(), CoreStatus::Restarting { attempt: 1 });
        assert!(!channel::is_ready());
        on_sidecar_stopped("SIDECAR_CRASH_LOOP", "");
        assert!(matches!(status::current(), CoreStatus::Failed { .. }));
    }
}
