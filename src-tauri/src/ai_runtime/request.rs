//! 具名请求转发：按声明把插件递上来的字段与 blob 组装成 multipart 发往运行时。
//!
//! 早先这里是一个 `synthesize()`，`text` / `emotion_alpha` / `speaker_audio` 这些
//! 名字直接写在宿主源码里——等于宿主知道自己在做语音合成。现在宿主只知道"有一个
//! 叫某某的请求，它有这些部件"，具体是什么由清单说了算。
//!
//! **只转发声明过的键**。插件递来的其它字段一律丢弃：转发通道不该变成往沙箱外
//! 进程塞任意参数的入口。

use std::collections::BTreeMap;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use super::AiRuntimeService;
use crate::plugin::manifest::ai_runtime::AiRuntimeRequest;
use tokio::sync::oneshot;

/// 单个文本字段的长度上限。合成正文这类字段本身就可能很长，给足余量即可，
/// 目的只是防止插件把几百 MB 塞进 multipart。
const MAX_FIELD_BYTES: usize = 64 * 1024;
/// `json` / `text` 响应的上限。这两种要整体进内存再进 IPC 字符串，不能按"反正
/// 是文本"放行——真要回传大结果，声明成 `blob` 走落盘那条路。
const MAX_TEXT_RESPONSE_BYTES: usize = 1024 * 1024;

type ServiceKey = usize;
type RequestKey = uuid::Uuid;
type Inflight = HashMap<ServiceKey, HashMap<RequestKey, oneshot::Sender<()>>>;

fn inflight() -> &'static Mutex<Inflight> {
    static INFLIGHT: OnceLock<Mutex<Inflight>> = OnceLock::new();
    INFLIGHT.get_or_init(|| Mutex::new(HashMap::new()))
}

fn service_key(service: &AiRuntimeService) -> ServiceKey {
    service as *const AiRuntimeService as usize
}

struct InflightGuard {
    service: ServiceKey,
    request: RequestKey,
}

impl InflightGuard {
    fn register(service: &AiRuntimeService) -> (Self, oneshot::Receiver<()>) {
        let service = service_key(service);
        let request = uuid::Uuid::new_v4();
        let (cancel, cancelled) = oneshot::channel();
        inflight()
            .lock()
            .expect("AI runtime inflight lock poisoned")
            .entry(service)
            .or_default()
            .insert(request, cancel);
        (Self { service, request }, cancelled)
    }
}

impl Drop for InflightGuard {
    fn drop(&mut self) {
        let mut inflight = inflight()
            .lock()
            .expect("AI runtime inflight lock poisoned");
        if let Some(requests) = inflight.get_mut(&self.service) {
            requests.remove(&self.request);
            if requests.is_empty() {
                inflight.remove(&self.service);
            }
        }
    }
}

/// 取消某个服务发出的全部在途请求，供账号切换 teardown 调用。
pub(super) fn cancel_inflight(service: &AiRuntimeService) {
    let requests = inflight()
        .lock()
        .expect("AI runtime inflight lock poisoned")
        .remove(&service_key(service))
        .unwrap_or_default();
    for cancel in requests.into_values() {
        let _ = cancel.send(());
    }
}

/// 命令层取好字节的二进制部件。
pub struct RequestBlob {
    pub name: String,
    pub media_type: String,
    pub bytes: Vec<u8>,
}

/// 响应体，形态由声明的 `response.kind` 决定。
pub enum RequestBody {
    /// 原始字节，由命令层存进 workspace blob 后把 id 回给插件。
    Blob(Vec<u8>),
    Json(serde_json::Value),
    Text(String),
}

/// 转发结果：响应体 + 声明允许回传的响应头。
pub struct RequestOutput {
    pub body: RequestBody,
    pub headers: BTreeMap<String, String>,
}

impl AiRuntimeService {
    pub async fn request(
        &self,
        name: &str,
        input: &serde_json::Value,
        blobs: Vec<RequestBlob>,
    ) -> Result<RequestOutput, String> {
        let declaration = self
            .spec()
            .request(name)
            .ok_or_else(|| format!("AI_RUNTIME_REQUEST_UNKNOWN:{name}"))?;
        // 合规确认位（如声音权利确认）由宿主把关：这类开关放在插件里，改一行 UI
        // 代码就能绕过，而它存在的意义恰恰是"不能被顺手绕过"。
        for confirmation in &declaration.confirmations {
            if input.get(confirmation).and_then(serde_json::Value::as_bool) != Some(true) {
                return Err(format!("AI_RUNTIME_CONFIRMATION_REQUIRED:{confirmation}"));
            }
        }
        let endpoint = self.resolve_endpoint().await?;
        let form = build_form(declaration, input, blobs)?;
        let (_inflight, cancelled) = InflightGuard::register(self);
        let operation = async {
            let response = self
                .http_client()
                .post(format!("{}{}", endpoint.base, declaration.path))
                .bearer_auth(endpoint.token)
                .multipart(form)
                .timeout(std::time::Duration::from_secs(u64::from(
                    declaration.timeout_secs,
                )))
                .send()
                .await
                .map_err(|error| format!("AI_RUNTIME_REQUEST_FAILED:{error}"))?;
            if !response.status().is_success() {
                let status = response.status();
                let detail = response.text().await.unwrap_or_default();
                return Err(format!("AI_RUNTIME_REQUEST_FAILED:{status}:{detail}"));
            }
            let headers = declaration
                .response
                .headers
                .iter()
                .filter_map(|name| {
                    let value = response.headers().get(name)?.to_str().ok()?;
                    Some((name.clone(), value.to_owned()))
                })
                .collect();
            let bytes = response
                .bytes()
                .await
                .map_err(|error| format!("AI_RUNTIME_REQUEST_FAILED:{error}"))?;
            Ok(RequestOutput {
                body: parse_body(&declaration.response.kind, bytes.to_vec())?,
                headers,
            })
        };
        tokio::select! {
            result = operation => result,
            _ = cancelled => Err("AI_RUNTIME_REQUEST_CANCELLED".to_owned()),
        }
    }
}

fn parse_body(kind: &str, bytes: Vec<u8>) -> Result<RequestBody, String> {
    if kind == "blob" {
        return Ok(RequestBody::Blob(bytes));
    }
    if bytes.len() > MAX_TEXT_RESPONSE_BYTES {
        return Err("AI_RUNTIME_RESPONSE_TOO_LARGE".to_owned());
    }
    let text = String::from_utf8(bytes).map_err(|_| "AI_RUNTIME_RESPONSE_INVALID".to_owned())?;
    match kind {
        "text" => Ok(RequestBody::Text(text)),
        _ => serde_json::from_str(&text)
            .map(RequestBody::Json)
            .map_err(|_| "AI_RUNTIME_RESPONSE_INVALID".to_owned()),
    }
}

fn build_form(
    declaration: &AiRuntimeRequest,
    input: &serde_json::Value,
    blobs: Vec<RequestBlob>,
) -> Result<reqwest::multipart::Form, String> {
    let mut form = reqwest::multipart::Form::new();
    for (name, value) in &declaration.constants {
        form = form.text(name.clone(), value.clone());
    }
    for field in &declaration.fields {
        let value = match input.get(&field.name) {
            Some(value) if !value.is_null() => Some(scalar_text(value, &field.name)?),
            _ => field.default.clone(),
        };
        match value {
            Some(value) => form = form.text(field.name.clone(), value),
            None if field.required => {
                return Err(format!("AI_RUNTIME_FIELD_REQUIRED:{}", field.name))
            }
            None => {}
        }
    }
    for blob in &declaration.blobs {
        let Some(supplied) = blobs.iter().find(|item| item.name == blob.name) else {
            if blob.required {
                return Err(format!("AI_RUNTIME_BLOB_REQUIRED:{}", blob.name));
            }
            continue;
        };
        form = form.part(
            blob.name.clone(),
            reqwest::multipart::Part::bytes(supplied.bytes.clone())
                .file_name(blob.file_name.clone())
                .mime_str(&supplied.media_type)
                .map_err(|_| "AI_RUNTIME_MEDIA_TYPE_INVALID".to_owned())?,
        );
    }
    Ok(form)
}

/// 把 JSON 标量转成 multipart 段值。数组与对象没有无歧义的文本形式，直接拒绝
/// ——静默序列化成 JSON 会让对端收到自己没预期的格式。
fn scalar_text(value: &serde_json::Value, name: &str) -> Result<String, String> {
    let text = match value {
        serde_json::Value::String(text) => text.clone(),
        serde_json::Value::Number(number) => number.to_string(),
        serde_json::Value::Bool(flag) => flag.to_string(),
        _ => return Err(format!("AI_RUNTIME_FIELD_INVALID:{name}")),
    };
    if text.len() > MAX_FIELD_BYTES {
        return Err(format!("AI_RUNTIME_FIELD_TOO_LARGE:{name}"));
    }
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn teardown_cancels_registered_inflight_requests() {
        let root = tempfile::tempdir().unwrap();
        let resources = tempfile::tempdir().unwrap();
        let service =
            AiRuntimeService::new_for_tests(root.path().to_owned(), resources.path().to_owned());
        let (_guard, cancelled) = InflightGuard::register(&service);

        cancel_inflight(&service);

        tokio::time::timeout(std::time::Duration::from_secs(1), cancelled)
            .await
            .expect("取消信号应立即送达")
            .expect("取消发送端应发送而不是直接丢弃");
    }

    fn declaration() -> AiRuntimeRequest {
        serde_json::from_value(serde_json::json!({
            "path": "/v1/synthesize",
            "timeout_secs": 900,
            "confirmations": ["rights_confirmed"],
            "fields": [
                { "name": "text", "required": true },
                { "name": "emotion_alpha", "default": "0.65" },
                { "name": "emotion_text" }
            ],
            "constants": { "rights_confirmed": "true" },
            "blobs": [
                { "name": "speaker_audio", "required": true, "file_name": "speaker.wav" },
                { "name": "emotion_audio", "file_name": "emotion.wav" }
            ],
            "response": { "kind": "blob", "file_name": "out.wav", "headers": ["x-duration"] }
        }))
        .expect("request declaration parses")
    }

    fn speaker() -> Vec<RequestBlob> {
        vec![RequestBlob {
            name: "speaker_audio".to_owned(),
            media_type: "audio/wav".to_owned(),
            bytes: vec![1, 2, 3],
        }]
    }

    #[test]
    fn required_field_and_blob_are_enforced() {
        let error = build_form(&declaration(), &serde_json::json!({}), speaker()).unwrap_err();
        assert_eq!(error, "AI_RUNTIME_FIELD_REQUIRED:text");
        let error = build_form(
            &declaration(),
            &serde_json::json!({ "text": "hi" }),
            Vec::new(),
        )
        .unwrap_err();
        assert_eq!(error, "AI_RUNTIME_BLOB_REQUIRED:speaker_audio");
    }

    /// 可选部件缺席不该报错，声明过缺省值的字段也不该因为插件没传就失败。
    #[test]
    fn optional_parts_are_skipped() {
        build_form(
            &declaration(),
            &serde_json::json!({ "text": "hi" }),
            speaker(),
        )
        .expect("optional parts may be absent");
    }

    /// 数组/对象没有无歧义的段值形式，宁可报错也不要悄悄塞一段 JSON 过去。
    #[test]
    fn non_scalar_values_are_rejected() {
        let error = build_form(
            &declaration(),
            &serde_json::json!({ "text": ["a", "b"] }),
            speaker(),
        )
        .unwrap_err();
        assert_eq!(error, "AI_RUNTIME_FIELD_INVALID:text");
    }

    /// 文本形态的响应必须真的是那个形态：半截 JSON 悄悄当字符串回给插件，错误
    /// 会在离现场很远的地方才暴露。
    #[test]
    fn text_kinds_validate_the_body() {
        assert!(matches!(
            parse_body("json", b"{\"ok\":true}".to_vec()),
            Ok(RequestBody::Json(_))
        ));
        assert_eq!(
            parse_body("json", b"{oops".to_vec()).err(),
            Some("AI_RUNTIME_RESPONSE_INVALID".to_owned())
        );
        assert_eq!(
            parse_body("text", vec![0xff, 0xfe]).err(),
            Some("AI_RUNTIME_RESPONSE_INVALID".to_owned())
        );
        assert_eq!(
            parse_body("text", vec![b'x'; MAX_TEXT_RESPONSE_BYTES + 1]).err(),
            Some("AI_RUNTIME_RESPONSE_TOO_LARGE".to_owned())
        );
        // blob 不受文本上限约束：那条路径本来就是"大文件落盘换 id"。
        assert!(matches!(
            parse_body("blob", vec![0xff; MAX_TEXT_RESPONSE_BYTES + 1]),
            Ok(RequestBody::Blob(_))
        ));
    }

    #[test]
    fn oversized_field_is_rejected() {
        let error = build_form(
            &declaration(),
            &serde_json::json!({ "text": "x".repeat(MAX_FIELD_BYTES + 1) }),
            speaker(),
        )
        .unwrap_err();
        assert_eq!(error, "AI_RUNTIME_FIELD_TOO_LARGE:text");
    }
}
