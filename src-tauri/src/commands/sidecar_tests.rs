//! `commands::sidecar` 的单测（从 `sidecar.rs` 原样搬出，给 `_inner` 拆分腾行数）。
use super::*;
// 父模块只在 gui 档导入它；无界面（terminal-host）档带测试编译时要自己导。
use super::validate::validate_filename;

#[test]
fn sidecar_proxy_path_rejects_absolute_urls() {
    assert!(validate_sidecar_proxy_path("http://127.0.0.1:1/api/v1/kb").is_err());
    assert!(validate_sidecar_proxy_path("/api/v1/kb/upload").is_ok());
}

/// 前端代发够不着宿主专用路由：编码绕过、尾斜杠、查询串都一样拒。
#[test]
fn sidecar_proxy_path_rejects_host_only_routes() {
    for path in [
        "/api/v1/agent/steer",
        "/api/v1/agent/steer/",
        "/api/v1/agent/steer?x=1",
        "/api/v1/agent/%73teer",
        "/api/v1/skills/install/validate",
    ] {
        let err = validate_sidecar_proxy_path(path).expect_err(path);
        assert!(
            err.message.contains("host_only_path"),
            "{path}: {}",
            err.message
        );
    }
    assert!(validate_sidecar_proxy_path("/api/v1/agent/stream").is_ok());
}

/// 代发经管道到 sidecar：content-type 跟着 body 走、其余白名单头照转、从不带宿主专用标记。
#[tokio::test]
async fn proxy_request_goes_through_pipe_without_internal_flag() {
    use crate::sidecar::pipe::fake_http::{self, FakeResponse};
    const GENERATION: u64 = 3;
    let sidecar = fake_http::serve(GENERATION, |_| {
        FakeResponse::ok_json(&serde_json::json!({"success": true}))
    });
    let request = SidecarJsonRequest {
        method: "post".into(),
        path: "/api/v1/kb/search".into(),
        body: Some(r#"{"q":"x"}"#.into()),
        headers: vec![
            SidecarProxyHeader {
                name: "Content-Type".into(),
                value: "application/merge-patch+json".into(),
            },
            SidecarProxyHeader {
                name: "Accept".into(),
                value: "application/json".into(),
            },
            SidecarProxyHeader {
                name: "Authorization".into(),
                value: "Bearer leak".into(),
            },
        ],
    };
    let method = parse_sidecar_proxy_method(&request.method).unwrap();
    let response = send_sidecar_json(&sidecar_proxy_client(GENERATION), &method, &request)
        .await
        .unwrap();
    assert_eq!(response.status, 200);
    assert!(response.content_type.starts_with("application/json"));

    let hits = sidecar.requests_to("/api/v1/kb/search");
    assert_eq!(hits.len(), 1);
    let hit = &hits[0];
    assert_eq!(hit.method, "POST");
    assert!(!hit.internal, "前端代发不得带宿主专用标记");
    assert_eq!(
        hit.header("content-type"),
        Some("application/merge-patch+json")
    );
    assert_eq!(hit.header("accept"), Some("application/json"));
    assert_eq!(hit.header("authorization"), None);
    assert_eq!(hit.json()["q"], "x");
}

#[test]
fn sidecar_proxy_method_allowlist_is_stable() {
    assert_eq!(
        parse_sidecar_proxy_method("post").unwrap(),
        reqwest::Method::POST
    );
    assert!(parse_sidecar_proxy_method("TRACE").is_err());
}

#[test]
fn sidecar_proxy_header_allowlist_only_forwards_json_headers() {
    assert_eq!(
        normalize_forwarded_header("Content-Type", "application/json"),
        Some(("content-type", "application/json".to_string()))
    );
    assert!(normalize_forwarded_header("Authorization", "Bearer token").is_none());
    assert!(normalize_forwarded_header("Accept", "bad\r\nx").is_none());
}

#[test]
fn kb_upload_rejects_pathlike_filename() {
    assert!(validate_filename("notes.txt").is_ok());
    assert!(validate_filename("../notes.txt").is_err());
    assert!(validate_filename("nested\\notes.txt").is_err());
}

fn json_response(body: &str) -> SidecarJsonResponse {
    SidecarJsonResponse {
        status: 200,
        content_type: "application/json".to_string(),
        body: body.to_string(),
    }
}

#[test]
fn scope_not_pushed_detected_on_error_envelope() {
    // 真实形状：HTTP 200 + 信封 success=false（sidecar 不用 4xx 表达业务失败）。
    assert!(is_scope_not_pushed(&json_response(
        r#"{"success":false,"error":"SCOPE_NOT_PUSHED: user_root required to persist general settings","code":null}"#
    )));
    assert!(is_scope_not_pushed(&json_response(
        r#"{"success":false,"error":"SCOPE_NOT_PUSHED: scope fields not yet pushed by host: [kb_db_path]"}"#
    )));
}

#[test]
fn scope_not_pushed_ignores_marker_inside_payload() {
    // 对话历史 / 诊断清单可能把错误码当正文搬运，误判会白推一次 scope。
    assert!(!is_scope_not_pushed(&json_response(
        r#"{"success":true,"data":{"text":"SCOPE_NOT_PUSHED 是什么意思"}}"#
    )));
    assert!(!is_scope_not_pushed(&json_response(
        r#"{"success":false,"error":"BAD_REQUEST: unrelated"}"#
    )));
    assert!(!is_scope_not_pushed(&SidecarJsonResponse {
        status: 500,
        content_type: "text/plain".to_string(),
        body: "SCOPE_NOT_PUSHED".to_string(),
    }));
}
