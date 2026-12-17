//! 出口审计（对齐稿 v0.1 §3.4「每个请求进审计日志」）：只记 origin、方法、状态码、字节数和结果，
//! 不记路径、请求头和 body。析构时落一条，所以取消、任务被中止也有记录。

use std::time::Instant;

use reqwest::Method;

use super::origin::NormalizedOrigin;

/// 没走到结尾就被丢弃（对端取消、管道断）时的结果。
const OUTCOME_ABORTED: &str = "aborted";
const OUTCOME_OK: &str = "ok";

pub(crate) struct Audit {
    origin: NormalizedOrigin,
    method: Method,
    started: Instant,
    pub request_bytes: usize,
    pub status: Option<u16>,
    pub response_bytes: usize,
    outcome: String,
}

impl Audit {
    pub(crate) fn new(origin: NormalizedOrigin, method: Method) -> Self {
        Self {
            origin,
            method,
            started: Instant::now(),
            request_bytes: 0,
            status: None,
            response_bytes: 0,
            outcome: OUTCOME_ABORTED.to_owned(),
        }
    }

    pub(crate) fn ok(&mut self) {
        OUTCOME_OK.clone_into(&mut self.outcome);
    }

    /// 失败：记错误码。
    pub(crate) fn failed(&mut self, code: &str) {
        code.clone_into(&mut self.outcome);
    }
}

impl Drop for Audit {
    fn drop(&mut self) {
        tracing::info!(
            target: "stabledge::sidecar_upstream",
            origin = %self.origin,
            method = %self.method,
            status = self.status,
            request_bytes = self.request_bytes,
            response_bytes = self.response_bytes,
            elapsed_ms = self.started.elapsed().as_millis(),
            outcome = %self.outcome,
            "net.upstream"
        );
    }
}
