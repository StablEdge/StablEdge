//! 把 Cookie 注入 Edge 的默认 browser context（`Storage.setCookies`）。
//!
//! 先整批设置；整批被拒（某一条非法会让 Chromium 拒掉整个请求）时退回逐条设置，单条失败
//! 只计数，不连累其它条目。日志只记条数，不记名称与值。

use super::cdp::CdpClient;
use crate::agent_browser::cookies::cdp::{to_cdp_cookies, InjectReport};
use crate::agent_browser::cookies::CookieRecord;
use serde_json::{json, Value};
use std::future::Future;
use std::sync::Arc;

const SET_COOKIES: &str = "Storage.setCookies";

/// 经 CDP 注入；`cdp` 作用于默认 browser context，标签创建之前也可调用。
pub(crate) async fn inject_via_cdp(cdp: Arc<CdpClient>, records: &[CookieRecord]) -> InjectReport {
    inject(
        |params| {
            let cdp = cdp.clone();
            async move {
                cdp.send(SET_COOKIES, json!({ "cookies": params }), None)
                    .await
                    .is_ok()
            }
        },
        records,
    )
    .await
}

/// 用 `set_batch`（返回该批是否被接受）注入记录，统计成功与失败（含非法跳过）条数。
pub(crate) async fn inject<F, Fut>(set_batch: F, records: &[CookieRecord]) -> InjectReport
where
    F: Fn(Vec<Value>) -> Fut,
    Fut: Future<Output = bool>,
{
    let prepared = to_cdp_cookies(records);
    let mut report = InjectReport {
        applied: 0,
        failed: prepared.invalid,
    };
    if prepared.params.is_empty() {
        return report;
    }
    let total = prepared.params.len();
    if set_batch(prepared.params.clone()).await {
        report.applied = total;
        return report;
    }
    for param in prepared.params {
        if set_batch(vec![param]).await {
            report.applied += 1;
        } else {
            report.failed += 1;
        }
    }
    tracing::debug!(
        target: "stabledge::agent_browser",
        applied = report.applied,
        failed = report.failed,
        "batch cookie import rejected; fell back to per-cookie import"
    );
    report
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    fn record(name: &str) -> CookieRecord {
        CookieRecord {
            name: name.into(),
            value: "v".into(),
            domain: ".example.com".into(),
            path: "/".into(),
            expires: None,
            http_only: false,
            secure: true,
            same_site: None,
            partition_key: None,
        }
    }

    /// 拒绝任何包含名为 `bad` 的 Cookie 的请求，并记录每次请求的条数。
    async fn run(records: &[CookieRecord]) -> (InjectReport, Vec<usize>) {
        let calls = Mutex::new(Vec::new());
        let report = inject(
            |params: Vec<Value>| {
                calls.lock().unwrap().push(params.len());
                let ok = !params.iter().any(|p| p["name"] == "bad");
                async move { ok }
            },
            records,
        )
        .await;
        (report, calls.into_inner().unwrap())
    }

    #[tokio::test]
    async fn whole_batch_succeeds_in_one_call() {
        let (report, calls) = run(&[record("a"), record("b")]).await;
        assert_eq!((report.applied, report.failed), (2, 0));
        assert_eq!(calls, vec![2]);
    }

    #[tokio::test]
    async fn single_failure_does_not_block_others() {
        let (report, calls) = run(&[record("a"), record("bad"), record("c"), record("")]).await;
        assert_eq!(report.applied, 2);
        assert_eq!(report.failed, 2, "one rejected by Edge + one invalid name");
        assert_eq!(calls, vec![3, 1, 1, 1]);
    }

    /// 日志经全局的线程缓冲捕获（11-23 改，见 `test_support::log_capture`）：原来的线程级 `set_default`
    /// 在模块并行跑时会被别的用例先注册同一 callsite 缓存成 never，偶尔一行都收不到。
    /// 注入在本测试自己的 current_thread 运行时里跑，事件与缓冲在同一线程。
    #[test]
    fn logs_never_contain_cookie_values() {
        let mut secret = record("bad");
        secret.value = "TOP-SECRET-COOKIE-VALUE".into();
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("runtime");
        let ((report, _), logs) =
            crate::test_support::log_capture::capture_at(tracing::Level::DEBUG, || {
                runtime.block_on(run(&[record("a"), secret]))
            });
        assert_eq!((report.applied, report.failed), (1, 1));
        assert!(
            logs.contains("per-cookie import"),
            "fallback must be logged: {logs}"
        );
        assert!(!logs.contains("TOP-SECRET-COOKIE-VALUE"));
    }

    #[tokio::test]
    async fn nothing_valid_sends_nothing() {
        let (report, calls) = run(&[record("")]).await;
        assert_eq!((report.applied, report.failed), (0, 1));
        assert!(calls.is_empty());
    }
}
