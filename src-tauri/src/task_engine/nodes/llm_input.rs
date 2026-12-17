//! llm 节点的输入拼装（同 `flow/nodes/runners/llm.ts`）：用户文本、图片、消息与请求参数。
//!
//! - 用户文本 = `context` + `data` + 解析后的 `prompt`，非空的用空行连接；`data` 不是字符串时按 2 空格
//!   缩进的 JSON；
//! - 图片：`image` 口的值（字符串里的引用先解析）去空白，`data:image/` 与 http(s) 链接原样带，其余当本机
//!   路径读成 data URL（上限同宿主 `fs_read_as_data_url`）；
//! - 参数：配了温度就带；`thinking = off` 显式发 `disabled`（不发等于交给模型默认）；否则配了档位就发
//!   `enabled` + 档位（宿主不按模型能力校验档位）。

use std::path::Path;

use base64::Engine;
use serde_json::{json, Map, Value};

use crate::commands::media_download::FS_READ_DATA_URL_MAX_BYTES;
use crate::commands::task_storage::types::LlmNodeConfig;
use crate::task_engine::constants::ports;
use crate::task_engine::llm_constants::{body, image};
use crate::task_engine::node_constants::{node_ports, THINKING_OFF};
use crate::task_engine::registry::{FlowOutputs, Outputs};
use crate::task_engine::template::{resolve_value, stringify};
use crate::task_engine::text::{keys, params, RunText};

/// JS 的真值判断（`if (inputs.context)`）。
fn truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) | Some(Value::Bool(false)) => false,
        Some(Value::String(text)) => !text.is_empty(),
        Some(Value::Number(n)) => n.as_f64().is_some_and(|v| v != 0.0 && !v.is_nan()),
        Some(_) => true,
    }
}

pub(super) fn user_text(inputs: &Outputs, prompt: &str) -> String {
    let mut parts = Vec::new();
    for port in [node_ports::CONTEXT, ports::DATA] {
        let value = inputs.get(port);
        if truthy(value) {
            parts.push(stringify(value));
        }
    }
    if !prompt.is_empty() {
        parts.push(prompt.to_string());
    }
    parts.join(body::TEXT_JOIN)
}

pub(super) fn messages(system: &str, user_text: &str, image_url: Option<&str>) -> Value {
    let mut messages = Vec::new();
    if !system.is_empty() {
        messages.push(json!({ body::ROLE: body::ROLE_SYSTEM, body::CONTENT: system }));
    }
    let content = match image_url {
        Some(url) => {
            let mut parts = Vec::new();
            if !user_text.trim().is_empty() {
                parts.push(json!({ body::PART_TYPE: body::PART_TEXT, body::PART_TEXT: user_text }));
            }
            parts.push(json!({
                body::PART_TYPE: body::PART_IMAGE_URL,
                body::PART_IMAGE_URL: { body::IMAGE_URL: url, body::IMAGE_DETAIL: body::IMAGE_DETAIL_AUTO },
            }));
            Value::Array(parts)
        }
        None => Value::String(user_text.to_string()),
    };
    messages.push(json!({ body::ROLE: body::ROLE_USER, body::CONTENT: content }));
    Value::Array(messages)
}

pub(super) fn request_params(config: &LlmNodeConfig) -> Value {
    let mut out = Map::new();
    if let Some(temperature) = config.temperature {
        out.insert(body::TEMPERATURE.into(), json!(temperature));
    }
    let effort = config.reasoning_effort.as_deref().map(str::trim);
    if config.thinking.as_deref() == Some(THINKING_OFF) {
        out.insert(body::THINKING.into(), json!(body::THINKING_DISABLED));
    } else if let Some(effort) = effort.filter(|e| !e.is_empty()) {
        out.insert(body::THINKING.into(), json!(body::THINKING_ENABLED));
        out.insert(body::REASONING_EFFORT.into(), json!(effort));
    }
    Value::Object(out)
}

fn read_failed(detail: impl Into<Value>) -> RunText {
    RunText::new(keys::NODE_ERROR).with(params::DETAIL, detail)
}

/// 扩展名 → MIME（纯函数，单测用）。
pub(super) fn mime_of(path: &str) -> &'static str {
    let ext = Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase);
    image::MIME_BY_EXT
        .iter()
        .find(|(known, _)| Some(*known) == ext.as_deref())
        .map_or(image::MIME_FALLBACK, |(_, mime)| *mime)
}

/// 本机文件 → data URL；错误里只带系统错误种类，不带路径。
async fn local_data_url(path: &str) -> Result<String, RunText> {
    let kind = |error: std::io::Error| read_failed(error.kind().to_string());
    let size = tokio::fs::metadata(path).await.map_err(kind)?.len();
    if size > FS_READ_DATA_URL_MAX_BYTES {
        return Err(read_failed(format!(
            "{size} > {FS_READ_DATA_URL_MAX_BYTES}"
        )));
    }
    let bytes = tokio::fs::read(path).await.map_err(kind)?;
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
    Ok(format!(
        "{}{}{}{encoded}",
        image::DATA_URL_SCHEME,
        mime_of(path),
        image::DATA_URL_BASE64
    ))
}

/// 图片输入 → 交给模型的 URL；没有图片时 `None`。
pub(super) async fn image_url(
    inputs: &Outputs,
    flow: &FlowOutputs,
) -> Result<Option<String>, RunText> {
    let raw = inputs.get(node_ports::IMAGE);
    if !truthy(raw) {
        return Ok(None);
    }
    let resolved = match raw {
        Some(Value::String(text)) => resolve_value(text, flow)?,
        Some(other) => other.clone(),
        None => Value::Null,
    };
    let Some(text) = resolved.as_str().map(str::trim).filter(|t| !t.is_empty()) else {
        return Ok(None);
    };
    let linked = [
        image::DATA_IMAGE_PREFIX,
        image::HTTP_PREFIX,
        image::HTTPS_PREFIX,
    ]
    .iter()
    .any(|prefix| text.starts_with(prefix));
    if linked {
        return Ok(Some(text.to_string()));
    }
    local_data_url(text).await.map(Some)
}

#[cfg(test)]
#[path = "llm_input_tests.rs"]
mod tests;
