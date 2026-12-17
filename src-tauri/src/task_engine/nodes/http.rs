//! http_request：经 [`flow_http_core::send`] 发请求（同 `flow/nodes/runners/httpRequest.ts`）。
//!
//! url、请求头的值、请求体都解析变量引用；`bodyType` 为 json / form 且没写 content-type 时补缺省值，
//! none 时不带请求体。非 2xx 不算失败（状态码交给下游判断）。输出 `{body, status_code, headers, truncated}`。

use std::collections::HashMap;

use serde_json::Value;

use super::{error_text, mismatch, outputs};
use crate::commands::flow_http_core::{
    self, FlowHttpRequestInput, FlowHttpResponse, FLOW_HTTP_CLIENT_FAILED, FLOW_HTTP_READ_FAILED,
    FLOW_HTTP_REQUEST_FAILED,
};
use crate::commands::task_storage::types::{
    HttpBodyType, HttpMethod, HttpRequestNodeConfig, TaskNode,
};
use crate::task_engine::node_constants::{
    node_ports, CONTENT_TYPE_FORM, CONTENT_TYPE_JSON, HEADER_CONTENT_TYPE,
};
use crate::task_engine::registry::{FlowOutputs, NodeCall, NodeError, NodeFuture, Outputs};
use crate::task_engine::template::resolve_string;

/// 节点自己的码（写进 summary）；其余（如校验失败）由执行循环补总码，原码写在原文开头。
const KNOWN_CODES: &[&str] = &[
    FLOW_HTTP_CLIENT_FAILED,
    FLOW_HTTP_REQUEST_FAILED,
    FLOW_HTTP_READ_FAILED,
];

/// wire 上的方法 → 请求方法（图形版发的就是大写名）。
fn method_of(method: HttpMethod) -> reqwest::Method {
    match method {
        HttpMethod::Get => reqwest::Method::GET,
        HttpMethod::Post => reqwest::Method::POST,
        HttpMethod::Put => reqwest::Method::PUT,
        HttpMethod::Patch => reqwest::Method::PATCH,
        HttpMethod::Delete => reqwest::Method::DELETE,
        HttpMethod::Head => reqwest::Method::HEAD,
    }
}

/// 节点配置 → 请求（纯函数，单测用）。
fn request(
    config: &HttpRequestNodeConfig,
    flow: &FlowOutputs,
) -> Result<FlowHttpRequestInput, NodeError> {
    let mut headers = HashMap::new();
    for (name, value) in &config.headers {
        let value = resolve_string(value, flow).map_err(NodeError::Failed)?;
        headers.insert(name.clone(), value);
    }
    let has_content_type = headers
        .keys()
        .any(|name| name.eq_ignore_ascii_case(HEADER_CONTENT_TYPE));
    let default_type = match config.body_type {
        HttpBodyType::Json => Some(CONTENT_TYPE_JSON),
        HttpBodyType::Form => Some(CONTENT_TYPE_FORM),
        HttpBodyType::None | HttpBodyType::Raw => None,
    };
    if let Some(content_type) = default_type.filter(|_| !has_content_type) {
        headers.insert(HEADER_CONTENT_TYPE.to_string(), content_type.to_string());
    }
    let body = match config.body_type {
        HttpBodyType::None => String::new(),
        _ => resolve_string(&config.body, flow).map_err(NodeError::Failed)?,
    };
    Ok(FlowHttpRequestInput {
        method: method_of(config.method).as_str().to_string(),
        url: resolve_string(&config.url, flow).map_err(NodeError::Failed)?,
        headers,
        body,
        timeout_secs: config.timeout_secs,
    })
}

fn response_outputs(response: FlowHttpResponse) -> Outputs {
    let headers = response
        .headers
        .into_iter()
        .map(|(name, value)| (name, Value::String(value)))
        .collect();
    outputs([
        (node_ports::BODY, Value::String(response.body)),
        (node_ports::STATUS_CODE, Value::from(response.status)),
        (node_ports::HEADERS, Value::Object(headers)),
        (node_ports::TRUNCATED, Value::Bool(response.truncated)),
    ])
}

pub(crate) fn run(call: NodeCall<'_>) -> NodeFuture<'_> {
    Box::pin(async move {
        let TaskNode::HttpRequest { config, .. } = call.node else {
            return Err(mismatch(&call));
        };
        let input = request(config, call.outputs)?;
        let response = flow_http_core::send(input).await.map_err(|error| {
            NodeError::Failed(error_text(&error.code, &error.message, KNOWN_CODES))
        })?;
        Ok(response_outputs(response))
    })
}

#[cfg(test)]
#[path = "http_tests.rs"]
mod tests;
