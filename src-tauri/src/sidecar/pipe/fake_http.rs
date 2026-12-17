//! 单测夹具：用连接代码扮演 sidecar 的 `http` 方法，按路由函数回包，并装成本线程「当前这一代」。
//! 原来各处起一个回环 TCP 假 sidecar 的单测都改用它（回包形状同 Python `asgi.py`）。

use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};

use super::handlers::{HostCall, PipeHandlers, Reply};
use super::lifecycle;
use super::rpc::SidecarRpc;
use super::test_support::{pair, PipeEnd};
use super::wire::PipeErr;
use crate::ipc::sidecar_pipe_http::{fields, methods};

pub(crate) const OK: u16 = 200;
const JSON_HEADERS: [(&str, &str); 1] = [("content-type", "application/json")];

/// sidecar 收到的一次请求。
#[derive(Debug, Clone, Default)]
pub(crate) struct FakeRequest {
    pub method: String,
    pub path: String,
    pub query: String,
    pub headers: Vec<(String, String)>,
    pub internal: bool,
    pub body: Vec<u8>,
}

impl FakeRequest {
    pub(crate) fn json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap_or(Value::Null)
    }

    pub(crate) fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }
}

#[derive(Default)]
pub(crate) struct FakeResponse {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
    /// 回包前等多久（测客户端超时用）。
    pub delay: Duration,
}

impl FakeResponse {
    pub(crate) fn json(status: u16, body: &Value) -> Self {
        Self {
            status,
            headers: JSON_HEADERS
                .iter()
                .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
                .collect(),
            body: body.to_string().into_bytes(),
            ..Self::default()
        }
    }

    pub(crate) fn with_status(mut self, status: u16) -> Self {
        self.status = status;
        self
    }

    pub(crate) fn delayed(mut self, delay: Duration) -> Self {
        self.delay = delay;
        self
    }

    pub(crate) fn ok_json(body: &Value) -> Self {
        Self::json(OK, body)
    }

    pub(crate) fn status(status: u16) -> Self {
        Self {
            status,
            ..Self::default()
        }
    }

    pub(crate) fn text(status: u16, body: &str) -> Self {
        Self {
            status,
            body: body.as_bytes().to_vec(),
            ..Self::default()
        }
    }
}

type Route = Arc<dyn Fn(&FakeRequest) -> FakeResponse + Send + Sync>;

/// 一个在跑的假 sidecar。丢弃时管道断，句柄随之失效。
pub(crate) struct FakeSidecar {
    pub rpc: SidecarRpc,
    pub generation: u64,
    seen: Arc<Mutex<Vec<FakeRequest>>>,
    _host: PipeEnd,
    _sidecar: PipeEnd,
}

impl FakeSidecar {
    /// 至今收到的请求（按到达顺序）。
    pub(crate) fn requests(&self) -> Vec<FakeRequest> {
        self.seen.lock().expect("fake sidecar lock").clone()
    }

    /// 只看某个路径收到的请求。
    pub(crate) fn requests_to(&self, path: &str) -> Vec<FakeRequest> {
        self.requests()
            .into_iter()
            .filter(|r| r.path == path)
            .collect()
    }
}

fn pairs(value: &Value) -> Vec<(String, String)> {
    value
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|pair| {
                    Some((
                        pair.get(0)?.as_str()?.to_owned(),
                        pair.get(1)?.as_str()?.to_owned(),
                    ))
                })
                .collect()
        })
        .unwrap_or_default()
}

async fn answer(
    mut call: HostCall,
    route: Route,
    seen: Arc<Mutex<Vec<FakeRequest>>>,
) -> Result<Reply, PipeErr> {
    let mut body = Vec::new();
    if let Some(mut blob) = call.blob.take() {
        while let Some(bytes) = blob.next().await {
            body.extend(bytes);
        }
    }
    let params = &call.params;
    let request = FakeRequest {
        method: params[fields::METHOD]
            .as_str()
            .unwrap_or_default()
            .to_owned(),
        path: params[fields::PATH].as_str().unwrap_or_default().to_owned(),
        query: params[fields::QUERY]
            .as_str()
            .unwrap_or_default()
            .to_owned(),
        headers: pairs(&params[fields::HEADERS]),
        internal: params[fields::INTERNAL].as_bool().unwrap_or(false),
        body,
    };
    let response = route(&request);
    seen.lock().expect("fake sidecar lock").push(request);
    if !response.delay.is_zero() {
        tokio::time::sleep(response.delay).await;
    }
    let headers: Vec<[&String; 2]> = response.headers.iter().map(|(k, v)| [k, v]).collect();
    call.out
        .chunk(json!({fields::STATUS: response.status, fields::HEADERS: headers}))
        .await?;
    if !response.body.is_empty() {
        call.out.binary(&response.body).await?;
    }
    Ok(Reply::Streamed)
}

/// 起一个假 sidecar 并装成本线程的当前这一代（见 `lifecycle::with_current` 的单测分支）。
pub(crate) fn serve(
    generation: u64,
    route: impl Fn(&FakeRequest) -> FakeResponse + Send + Sync + 'static,
) -> FakeSidecar {
    let route: Route = Arc::new(route);
    let seen = Arc::new(Mutex::new(Vec::new()));
    let mut handlers = PipeHandlers::default();
    let (route_c, seen_c) = (route.clone(), seen.clone());
    handlers.register(methods::HTTP, move |call| {
        answer(call, route_c.clone(), seen_c.clone())
    });
    let (host, sidecar) = pair(PipeHandlers::default(), handlers);
    let rpc = SidecarRpc::new(host.shared.clone(), generation);
    lifecycle::install(rpc.clone());
    FakeSidecar {
        rpc,
        generation,
        seen,
        _host: host,
        _sidecar: sidecar,
    }
}
