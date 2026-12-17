//! 测试用本地 Storage：127.0.0.1 随机端口的 axum 服务。按「方法 + 路径」加查询串 / 请求体 /
//! 请求头的子集匹配挑第一条可用路由，能回 JSON 信封也能回纯文本（Markdown 原文）；
//! 记录收到的每个请求。`forge::tests_mock` 只能回 JSON，所以这里另写一个，不改它。

use axum::body::{to_bytes, Body};
use axum::http::{header::CONTENT_TYPE, Request, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Router;
use serde::Deserialize;
use serde_json::{Map, Value};
use std::sync::{Arc, Mutex};

const TEXT_CONTENT_TYPE: &str = "text/markdown; charset=utf-8";
/// 没有路由命中时回的状态，测试据此能看出是夹具漏写了路由。
const UNMATCHED_STATUS: StatusCode = StatusCode::IM_A_TEAPOT;

/// 一条预设路由（夹具 JSON 的 `storage[]` 直接反序列化成它）。
#[derive(Debug, Clone, Deserialize)]
pub(super) struct Route {
    pub(super) method: String,
    pub(super) path: String,
    #[serde(default)]
    pub(super) query_has: Map<String, Value>,
    #[serde(default)]
    pub(super) body_has: Map<String, Value>,
    /// 请求体里不得出现的字段。
    #[serde(default)]
    pub(super) body_lacks: Vec<String>,
    /// 请求头子集（名称小写）。
    #[serde(default)]
    pub(super) header_has: Map<String, Value>,
    pub(super) status: u16,
    #[serde(default)]
    pub(super) json: Option<Value>,
    #[serde(default)]
    pub(super) text: Option<String>,
}

/// 收到的请求。
#[derive(Debug, Clone)]
pub(super) struct Hit {
    pub(super) method: String,
    pub(super) path: String,
    pub(super) query: String,
    pub(super) headers: Vec<(String, String)>,
    pub(super) body: Value,
}

impl Hit {
    pub(super) fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(key, _)| key.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.as_str())
    }
}

#[derive(Default)]
struct Shared {
    routes: Mutex<Vec<Route>>,
    hits: Mutex<Vec<Hit>>,
}

pub(super) struct MockStorage {
    pub(super) base: String,
    shared: Arc<Shared>,
}

fn as_text(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        other => other.to_string(),
    }
}

fn matches(route: &Route, hit: &Hit) -> bool {
    if route.method != hit.method || route.path != hit.path {
        return false;
    }
    let query: Vec<(String, String)> = url::form_urlencoded::parse(hit.query.as_bytes())
        .into_owned()
        .collect();
    let query_ok = route.query_has.iter().all(|(key, want)| {
        query
            .iter()
            .any(|(name, value)| name == key && *value == as_text(want))
    });
    let body_ok = route
        .body_has
        .iter()
        .all(|(key, want)| hit.body.get(key) == Some(want));
    let lacks_ok = route
        .body_lacks
        .iter()
        .all(|key| hit.body.get(key).is_none());
    let header_ok = route
        .header_has
        .iter()
        .all(|(key, want)| hit.header(key) == Some(as_text(want).as_str()));
    query_ok && body_ok && lacks_ok && header_ok
}

fn respond(route: &Route) -> Response {
    let status = StatusCode::from_u16(route.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    if let Some(json) = &route.json {
        return (status, axum::Json(json.clone())).into_response();
    }
    let text = route.text.clone().unwrap_or_default();
    (status, [(CONTENT_TYPE, TEXT_CONTENT_TYPE)], text).into_response()
}

async fn handle(shared: Arc<Shared>, request: Request<Body>) -> Response {
    let method = request.method().to_string();
    let path = request.uri().path().to_string();
    let query = request.uri().query().unwrap_or_default().to_string();
    let headers = request
        .headers()
        .iter()
        .map(|(name, value)| {
            let text = value.to_str().unwrap_or_default().to_string();
            (name.as_str().to_string(), text)
        })
        .collect();
    let bytes = to_bytes(request.into_body(), usize::MAX)
        .await
        .unwrap_or_default();
    let body = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    let hit = Hit {
        method,
        path,
        query,
        headers,
        body,
    };
    let picked = shared
        .routes
        .lock()
        .unwrap()
        .iter()
        .find(|route| matches(route, &hit))
        .cloned();
    shared.hits.lock().unwrap().push(hit);
    match picked {
        Some(route) => respond(&route),
        None => (UNMATCHED_STATUS, "unmatched").into_response(),
    }
}

impl MockStorage {
    pub(super) async fn start(routes: Vec<Route>) -> Self {
        let shared = Arc::new(Shared::default());
        *shared.routes.lock().unwrap() = routes;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let state = shared.clone();
        let app = Router::new().fallback(move |request: Request<Body>| {
            let state = state.clone();
            async move { handle(state, request).await }
        });
        tokio::spawn(async move { axum::serve(listener, app).await });
        Self { base, shared }
    }

    pub(super) fn hits(&self) -> Vec<Hit> {
        self.shared.hits.lock().unwrap().clone()
    }
}
