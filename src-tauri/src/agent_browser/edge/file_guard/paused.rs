//! `Fetch.requestPaused` 的处理：裁决 → continue / fulfill（目录索引）/ fail。

use super::super::super::file_access::codes::{
    FETCH_DENY_REASON, INDEX_CONTENT_TYPE, INDEX_RESPONSE_CODE,
};
use super::super::super::file_access::verdict::{judge_url, FileVerdict};
use super::super::cdp::{CdpClient, GuardEvent};
use super::GuardContext;
use base64::Engine;
use serde_json::{json, Value};
use std::sync::Arc;

/// 把裁决翻成要发的 Fetch 命令（方法名 + 参数）。纯函数，便于单测。
pub(super) fn command_for(request_id: &str, verdict: &FileVerdict) -> (&'static str, Value) {
    match verdict {
        FileVerdict::Allow => ("Fetch.continueRequest", json!({ "requestId": request_id })),
        FileVerdict::Index(html) => (
            "Fetch.fulfillRequest",
            json!({
                "requestId": request_id,
                "responseCode": INDEX_RESPONSE_CODE,
                "responseHeaders": [{ "name": "Content-Type", "value": INDEX_CONTENT_TYPE }],
                "body": base64::engine::general_purpose::STANDARD.encode(html.as_bytes()),
            }),
        ),
        FileVerdict::Deny(_) => fail_command(request_id),
    }
}

fn fail_command(request_id: &str) -> (&'static str, Value) {
    (
        "Fetch.failRequest",
        json!({ "requestId": request_id, "errorReason": FETCH_DENY_REASON }),
    )
}

/// 裁决并应答一个被暂停的请求。放行命令发送失败时补一条拒绝，不留悬空。
pub(super) async fn decide(cdp: Arc<CdpClient>, context: Arc<GuardContext>, event: GuardEvent) {
    let Some(session_id) = event.session_id.as_deref() else {
        return;
    };
    let Some(request_id) = event.params.get("requestId").and_then(Value::as_str) else {
        return;
    };
    let url = event
        .params
        .pointer("/request/url")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let resource_type = event
        .params
        .get("resourceType")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let verdict = judge_url(context.judge.as_ref(), &context.thread_id, url).await;
    if let FileVerdict::Deny(reason) = &verdict {
        // 原因里带本地路径，info 只记资源类型，完整原因放 debug。
        tracing::info!(
            target: "stabledge::agent_browser",
            resource_type,
            "file guard: denied a local file request"
        );
        tracing::debug!(target: "stabledge::agent_browser", %reason, "file guard denial reason");
    }
    let (method, params) = command_for(request_id, &verdict);
    let sent = cdp.send(method, params, Some(session_id)).await;
    if let Err(error) = sent {
        tracing::warn!(
            target: "stabledge::agent_browser",
            method,
            %error,
            "file guard: responding to a paused request failed"
        );
        if !matches!(verdict, FileVerdict::Deny(_)) {
            let (fail, params) = fail_command(request_id);
            let _ = cdp.send(fail, params, Some(session_id)).await;
        }
    }
}
