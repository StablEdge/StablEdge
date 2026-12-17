//! Storage 请求通道：租约、请求头、统一信封、401 续一次、改密门禁上报、超时。
//! 行为对齐前端 `storageClient.ts` 的 `fetchStorage` / `readEnvelope`；读请求不做 5xx 重试。
//!
//! 日志只记方法、路径、状态码、信封码与 `X-Request-Id`，不记 token、查询串、正文与服务端 message。

use super::codes::{msg_http_status, MSG_INVALID_DATA, MSG_INVALID_ENVELOPE};
use super::constants::{
    BEARER_PREFIX, CONNECT_TIMEOUT, CONTENT_TYPE_JSON, ENVELOPE_CODE, ENVELOPE_DATA,
    ENVELOPE_MESSAGE, HTTP_UNAUTHORIZED, READ_TIMEOUT, REQUEST_ID_HEADER, STORAGE_CODE_OK,
    STORAGE_PATH,
};
use super::credentials::{CredentialSource, StorageCredential};
use super::error::{KbError, KbErrorKind};
use crate::commands::file_manager::cloud_open::fetch::{
    CLIENT_PLATFORM, CLIENT_PLATFORM_HEADER, DEVICE_HEADER,
};
use crate::credentials::{password_change_report, password_changed};
use reqwest::header::{HeaderValue, AUTHORIZATION, CONTENT_TYPE};
use reqwest::Method;
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::{Map, Value};
use std::sync::Arc;
use std::time::Duration;
use zeroize::Zeroizing;

/// 一次 Storage 调用：路径相对 `/api/v1/storage`，查询参数与请求体都由 `Serialize` 结构给出，
/// 字段顺序即发送顺序。
pub(crate) struct Call {
    method: Method,
    path: String,
    query: Vec<(String, String)>,
    body: Option<Value>,
}

fn to_value(value: &impl Serialize) -> Value {
    serde_json::to_value(value).unwrap_or(Value::Null)
}

impl Call {
    fn new(method: Method, path: impl Into<String>, body: Option<Value>) -> Self {
        Self {
            method,
            path: path.into(),
            query: Vec::new(),
            body,
        }
    }

    pub(crate) fn get(path: impl Into<String>) -> Self {
        Self::new(Method::GET, path, None)
    }

    pub(crate) fn delete(path: impl Into<String>) -> Self {
        Self::new(Method::DELETE, path, None)
    }

    pub(crate) fn post(path: impl Into<String>, body: &impl Serialize) -> Self {
        Self::new(Method::POST, path, Some(to_value(body)))
    }

    pub(crate) fn patch(path: impl Into<String>, body: &impl Serialize) -> Self {
        Self::new(Method::PATCH, path, Some(to_value(body)))
    }

    /// 查询参数按 form-urlencoded 发送（同前端 `URLSearchParams`）；`None` 字段不发送。
    pub(crate) fn query(mut self, params: &impl Serialize) -> Self {
        if let Value::Object(map) = to_value(params) {
            for (key, value) in map {
                let text = match value {
                    Value::Null => continue,
                    Value::String(text) => text,
                    other => other.to_string(),
                };
                self.query.push((key, text));
            }
        }
        self
    }
}

struct Reply {
    status: u16,
    raw: Vec<u8>,
    request_id: String,
}

impl Reply {
    fn ok(&self) -> bool {
        reqwest::StatusCode::from_u16(self.status).is_ok_and(|s| s.is_success())
    }
}

pub(crate) struct StorageHttp {
    client: reqwest::Client,
    source: Arc<dyn CredentialSource>,
    request_timeout: Duration,
}

fn build_client() -> reqwest::Client {
    reqwest::Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .read_timeout(READ_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap_or_else(|error| {
            tracing::warn!(%error, "kb storage: http client build failed, using defaults");
            reqwest::Client::new()
        })
}

fn number_code(value: &Value) -> Option<i64> {
    value
        .as_i64()
        .or_else(|| value.as_f64().map(|number| number as i64))
}

fn reports_password_changed(raw: &[u8]) -> bool {
    let parsed: Option<Value> = serde_json::from_slice(raw).ok();
    password_changed::envelope_reports_password_changed(
        parsed.as_ref().and_then(|body| body.get(ENVELOPE_DATA)),
    )
}

fn bearer(credential: &StorageCredential) -> Result<HeaderValue, KbError> {
    let text = Zeroizing::new(format!("{BEARER_PREFIX}{}", credential.token.as_str()));
    let mut value =
        HeaderValue::from_str(&text).map_err(|_| KbError::new(KbErrorKind::Internal, None))?;
    value.set_sensitive(true);
    Ok(value)
}

impl StorageHttp {
    pub(crate) fn new(source: Arc<dyn CredentialSource>, request_timeout: Duration) -> Self {
        Self {
            client: build_client(),
            source,
            request_timeout,
        }
    }

    pub(crate) fn client(&self) -> &reqwest::Client {
        &self.client
    }

    pub(crate) async fn signed_in(&self) -> bool {
        self.source.signed_in().await
    }

    pub(crate) async fn credential(&self) -> Result<StorageCredential, KbError> {
        self.source
            .current()
            .await
            .map_err(|error| KbError::from_lease(&error))
    }

    /// 当前登录上下文（索引缓存分键用）。
    pub(crate) async fn context_id(&self) -> Result<String, KbError> {
        Ok(self.credential().await?.auth_context_id.clone())
    }

    /// 成功信封的 `data`（可能是 `null`）。
    pub(crate) async fn data(&self, call: Call) -> Result<Value, KbError> {
        let reply = self.send(&call).await?;
        self.decode(&call, &reply)
    }

    /// 成功信封的 `data` 解析成宽松类型；`data` 为 `null` 时按空对象解析。
    pub(crate) async fn typed<T: DeserializeOwned>(&self, call: Call) -> Result<T, KbError> {
        let data = match self.data(call).await? {
            Value::Null => Value::Object(Map::new()),
            other => other,
        };
        serde_json::from_value(data)
            .map_err(|_| KbError::new(KbErrorKind::InvalidResponse, Some(MSG_INVALID_DATA.into())))
    }

    /// 非信封的原文（如 Markdown 正文）；非 2xx 时按信封解析错误。
    pub(crate) async fn bytes(&self, call: Call) -> Result<Vec<u8>, KbError> {
        let reply = self.send(&call).await?;
        if reply.ok() {
            return Ok(reply.raw);
        }
        Err(self.decode(&call, &reply).err().unwrap_or_else(|| {
            KbError::new(KbErrorKind::Internal, Some(msg_http_status(reply.status)))
        }))
    }

    async fn send(&self, call: &Call) -> Result<Reply, KbError> {
        let credential = self.credential().await?;
        let reply = self.dispatch(&credential, call).await?;
        // 401 + PASSWORD_CHANGED：会话已被他处改密撤销，不续期、不重试（同前端）。
        if reply.status != HTTP_UNAUTHORIZED || reports_password_changed(&reply.raw) {
            return Ok(reply);
        }
        match self.source.renew(&credential).await {
            Ok(Some(next)) => self.dispatch(&next, call).await,
            Ok(None) => Ok(reply),
            Err(error) => {
                tracing::warn!(code = error.code(), "kb storage: renewal after 401 failed");
                Ok(reply)
            }
        }
    }

    async fn dispatch(
        &self,
        credential: &StorageCredential,
        call: &Call,
    ) -> Result<Reply, KbError> {
        let request_id = uuid::Uuid::new_v4().to_string();
        let url = format!("{}{STORAGE_PATH}{}", credential.base_url, call.path);
        let mut request = self
            .client
            .request(call.method.clone(), url)
            .timeout(self.request_timeout)
            .header(CONTENT_TYPE, CONTENT_TYPE_JSON)
            .header(CLIENT_PLATFORM_HEADER, CLIENT_PLATFORM)
            .header(REQUEST_ID_HEADER, &request_id)
            .header(AUTHORIZATION, bearer(credential)?);
        if !credential.device_id.is_empty() {
            request = request.header(DEVICE_HEADER, &credential.device_id);
        }
        if !call.query.is_empty() {
            request = request.query(&call.query);
        }
        if let Some(body) = &call.body {
            request = request.body(body.to_string());
        }
        let transport = |error: reqwest::Error| {
            tracing::warn!(
                method = %call.method,
                path = %call.path,
                request_id = %request_id,
                timeout = error.is_timeout(),
                connect = error.is_connect(),
                "kb storage: request failed before response"
            );
            KbError::unreachable()
        };
        let response = request.send().await.map_err(transport)?;
        let status = response.status().as_u16();
        let raw = response.bytes().await.map_err(transport)?.to_vec();
        Ok(Reply {
            status,
            raw,
            request_id,
        })
    }

    fn decode(&self, call: &Call, reply: &Reply) -> Result<Value, KbError> {
        let ok = reply.ok();
        if !ok {
            // 403 + 4223（强制改密）：上报 broker；本次仍按 403 归为 forbidden。
            password_change_report::rejected(reply.status, &String::from_utf8_lossy(&reply.raw));
        }
        let parsed: Option<Value> = serde_json::from_slice(&reply.raw).ok();
        let code = parsed
            .as_ref()
            .and_then(|body| body.get(ENVELOPE_CODE))
            .and_then(number_code);
        let (Some(mut envelope), Some(code)) = (parsed, code) else {
            tracing::warn!(
                method = %call.method,
                path = %call.path,
                status = reply.status,
                request_id = %reply.request_id,
                "kb storage: invalid response envelope"
            );
            let message = if ok {
                MSG_INVALID_ENVELOPE.to_string()
            } else {
                msg_http_status(reply.status)
            };
            let mut error = KbError::new(KbErrorKind::InvalidResponse, Some(message));
            error.status = reply.status;
            return Err(error);
        };
        if ok && code == STORAGE_CODE_OK {
            return Ok(envelope
                .get_mut(ENVELOPE_DATA)
                .map(Value::take)
                .unwrap_or(Value::Null));
        }
        tracing::warn!(
            method = %call.method,
            path = %call.path,
            status = reply.status,
            code,
            request_id = %reply.request_id,
            "kb storage: request rejected"
        );
        let message = envelope
            .get(ENVELOPE_MESSAGE)
            .and_then(Value::as_str)
            .filter(|text| !text.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| msg_http_status(reply.status));
        Err(KbError::classify(reply.status, code, message))
    }
}
