//! 测试用本地模拟平台：127.0.0.1 随机端口的 axum 服务，按「方法 + 原始路径」返回预设响应，
//! 并记录收到的请求（路径、查询串、关键请求头、请求体）。

use std::sync::{Arc, Mutex};

use axum::body::{to_bytes, Body};
use axum::http::{HeaderMap, Request, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Router;
use serde_json::Value;

/// 预设响应。
#[derive(Clone)]
pub struct MockResponse {
    pub status: u16,
    pub headers: Vec<(&'static str, String)>,
    pub body: Value,
}

pub fn json(status: u16, body: Value) -> MockResponse {
    MockResponse {
        status,
        headers: Vec::new(),
        body,
    }
}

impl MockResponse {
    pub fn header(mut self, name: &'static str, value: &str) -> Self {
        self.headers.push((name, value.to_string()));
        self
    }
}

struct Route {
    method: String,
    path: String,
    /// 依次返回；用完后重复最后一个。
    responses: Vec<MockResponse>,
    served: usize,
}

/// 收到的请求。
#[derive(Debug, Clone)]
pub struct Hit {
    pub method: String,
    pub path: String,
    pub query: String,
    pub headers: HeaderMap,
    pub body: Value,
    /// 请求体原文（表单请求用；JSON 请求看 `body`）。
    pub raw: String,
}

#[derive(Clone, Default)]
struct Shared {
    routes: Arc<Mutex<Vec<Route>>>,
    hits: Arc<Mutex<Vec<Hit>>>,
}

pub struct MockServer {
    pub base: String,
    shared: Shared,
}

impl MockServer {
    pub async fn start() -> Self {
        let shared = Shared::default();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let state = shared.clone();
        let app = Router::new().fallback(move |req: Request<Body>| {
            let state = state.clone();
            async move { handle(state, req).await }
        });
        tokio::spawn(async move { axum::serve(listener, app).await });
        Self { base, shared }
    }

    pub fn on(&self, method: &str, path: &str, responses: Vec<MockResponse>) -> &Self {
        self.shared.routes.lock().unwrap().push(Route {
            method: method.to_string(),
            path: path.to_string(),
            responses,
            served: 0,
        });
        self
    }

    pub fn hits(&self) -> Vec<Hit> {
        self.shared.hits.lock().unwrap().clone()
    }

    pub fn hits_to(&self, method: &str, path: &str) -> Vec<Hit> {
        self.hits()
            .into_iter()
            .filter(|h| h.method == method && h.path == path)
            .collect()
    }
}

async fn handle(state: Shared, req: Request<Body>) -> Response {
    let method = req.method().to_string();
    let path = req.uri().path().to_string();
    let query = req.uri().query().unwrap_or_default().to_string();
    let headers = req.headers().clone();
    let bytes = to_bytes(req.into_body(), usize::MAX)
        .await
        .unwrap_or_default();
    let body = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    state.hits.lock().unwrap().push(Hit {
        method: method.clone(),
        path: path.clone(),
        query,
        headers,
        body,
        raw: String::from_utf8_lossy(&bytes).into_owned(),
    });
    let picked = {
        let mut routes = state.routes.lock().unwrap();
        routes
            .iter_mut()
            .find(|r| r.method == method && r.path == path)
            .map(|route| {
                let index = route.served.min(route.responses.len() - 1);
                route.served += 1;
                route.responses[index].clone()
            })
    };
    let Some(mock) = picked else {
        return (
            StatusCode::NOT_FOUND,
            axum::Json(serde_json::json!({"message": "Not Found"})),
        )
            .into_response();
    };
    let mut response = (
        StatusCode::from_u16(mock.status).unwrap(),
        axum::Json(mock.body),
    )
        .into_response();
    for (name, value) in mock.headers {
        response.headers_mut().insert(name, value.parse().unwrap());
    }
    response
}
