//! Security Gateway 运行期 token 校验（P2-3）。
//!
//! 网关唯一的合法客户端是 sidecar；它在每个请求上带
//! [`SECURITY_TOKEN_HEADER`]，值由宿主 spawn 时经环境变量注入。本模块提供：
//!
//! - [`require_security_token`]：挂在 `build_router` 全部路由之后的中间件，
//!   缺失或不匹配一律 401，不区分路由；
//! - [`token_matches`]：唯一的常量时间比较实现，各路由的二次校验也只能调它。
//!
//! 插件 UI 端口（`build_plugin_ui_router`）**不**挂这层：iframe 靠资源 session
//! token 授权，走的是另一条能力链。

use axum::{
    body::Body,
    extract::{Request, State},
    http::{header, HeaderMap, HeaderValue, Response, StatusCode},
    middleware::Next,
};
use std::sync::Arc;

/// sidecar ↔ 宿主双向共用的 token 头。名字沿用插件 broker 时期的写法，
/// 语义早已是网关级 token。
pub const SECURITY_TOKEN_HEADER: &str = crate::plugin::constants::PLUGIN_BROKER_HEADER;
/// 中间件拒绝时的错误码。
pub const GATEWAY_UNAUTHORIZED: &str = "GATEWAY_UNAUTHORIZED";
const UNAUTHORIZED_MESSAGE: &str = "Security Gateway authentication failed";

/// 从请求头取出 sidecar 提供的 token；头缺失或非 ASCII 视为未提供。
pub fn supplied_token(headers: &HeaderMap) -> Option<&str> {
    headers
        .get(SECURITY_TOKEN_HEADER)
        .and_then(|value| value.to_str().ok())
}

/// 常量时间比较：先并入长度差，再逐字节或，避免按前缀长度泄露。
pub fn token_matches(supplied: Option<&str>, expected: &str) -> bool {
    let Some(supplied) = supplied else {
        return false;
    };
    if expected.is_empty() {
        // 没配置 token 等于网关没有身份，宁可全拒也不放行。
        return false;
    }
    let difference = supplied
        .as_bytes()
        .iter()
        .zip(expected.as_bytes())
        .fold(supplied.len() ^ expected.len(), |acc, (left, right)| {
            acc | usize::from(left ^ right)
        });
    difference == 0
}

/// 全路由 token 中间件。
pub async fn require_security_token(
    State(expected): State<Arc<String>>,
    request: Request,
    next: Next,
) -> Response<Body> {
    if token_matches(supplied_token(request.headers()), &expected) {
        return next.run(request).await;
    }
    tracing::warn!(
        target = "security_gateway",
        path = %request.uri().path(),
        "rejected request without valid gateway token"
    );
    unauthorized()
}

fn unauthorized_body() -> String {
    serde_json::json!({
        "code": GATEWAY_UNAUTHORIZED,
        "message": UNAUTHORIZED_MESSAGE,
        "retryable": false,
    })
    .to_string()
}

fn unauthorized() -> Response<Body> {
    let mut response = Response::new(Body::from(unauthorized_body()));
    *response.status_mut() = StatusCode::UNAUTHORIZED;
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/json"),
    );
    response
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{routing::post, Router};

    #[test]
    fn token_matches_requires_exact_value() {
        assert!(token_matches(Some("abc"), "abc"));
        assert!(!token_matches(Some("abd"), "abc"));
        assert!(!token_matches(Some("ab"), "abc"));
        assert!(!token_matches(Some("abcd"), "abc"));
        assert!(!token_matches(None, "abc"));
    }

    /// 空 token 是"宿主没配"，任何输入（包括空串）都不能通过。
    #[test]
    fn empty_expected_token_rejects_everything() {
        assert!(!token_matches(Some(""), ""));
        assert!(!token_matches(Some("x"), ""));
        assert!(!token_matches(None, ""));
    }

    #[test]
    fn unauthorized_body_carries_code() {
        let parsed: serde_json::Value = serde_json::from_str(&unauthorized_body()).unwrap();
        assert_eq!(parsed["code"], GATEWAY_UNAUTHORIZED);
        assert_eq!(parsed["retryable"], false);
    }

    #[tokio::test]
    async fn middleware_rejects_missing_and_wrong_token_and_passes_correct() {
        let expected = Arc::new("secret-token".to_string());
        let app = Router::new()
            .route("/secure/file/read", post(|| async { "ok" }))
            .layer(axum::middleware::from_fn_with_state(
                expected.clone(),
                require_security_token,
            ));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move { axum::serve(listener, app).await });
        let client = reqwest::Client::new();
        let url = format!("http://{address}/secure/file/read");

        let missing = client.post(&url).send().await.unwrap();
        assert_eq!(missing.status(), reqwest::StatusCode::UNAUTHORIZED);
        let body: serde_json::Value = missing.json().await.unwrap();
        assert_eq!(body["code"], GATEWAY_UNAUTHORIZED);

        let wrong = client
            .post(&url)
            .header(SECURITY_TOKEN_HEADER, "secret-tokem")
            .send()
            .await
            .unwrap();
        assert_eq!(wrong.status(), reqwest::StatusCode::UNAUTHORIZED);

        let right = client
            .post(&url)
            .header(SECURITY_TOKEN_HEADER, "secret-token")
            .send()
            .await
            .unwrap();
        assert_eq!(right.status(), reqwest::StatusCode::OK);
        assert_eq!(right.text().await.unwrap(), "ok");

        // 未知路径也先过 token：不给无 token 的调用方探测路由表的机会。
        let probe = client
            .post(format!("http://{address}/secure/does-not-exist"))
            .send()
            .await
            .unwrap();
        assert_eq!(probe.status(), reqwest::StatusCode::UNAUTHORIZED);
        server.abort();
    }
}
