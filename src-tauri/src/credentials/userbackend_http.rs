//! userbackend 请求的公共部分（从 `userbackend.rs` 拆出）：固定请求头、发请求、统一包络
//! `{code, message, data}` 的解包。`op` 分发（`POST /users`）和 REST 路径（邀请码加入、本月额度、
//! 充值配置）共用这一份，请求头不各写一遍。
//!
//! 日志与错误里不带 token、请求体和查询串。

use reqwest::Method;
use serde::Deserialize;
use serde_json::Value;

use super::{code, OpContext, OpError, UserBackendClient};

/// 客户端平台头：UB 按它认出桌面端。
pub(crate) const CLIENT_PLATFORM_HEADER: &str = "X-Client-Platform";
pub(crate) const CLIENT_PLATFORM: &str = "stabledge-desktop";
/// 本机设备标识头。
pub(crate) const DEVICE_HEADER: &str = "X-Device-Id";
const CONTENT_TYPE_HEADER: &str = "Content-Type";
const CONTENT_TYPE_JSON: &str = "application/json";
const AUTHORIZATION_HEADER: &str = "Authorization";
const BEARER_PREFIX: &str = "Bearer ";
/// 包络字段名。
pub(crate) const ENVELOPE_CODE: &str = "code";
#[cfg_attr(feature = "me", allow(dead_code))]
pub(crate) const ENVELOPE_MESSAGE: &str = "message";
pub(crate) const ENVELOPE_DATA: &str = "data";
/// DAB 转出来的 UB 错误放在 `detail` 里（`detail.error`）。
pub(crate) const ENVELOPE_DETAIL: &str = "detail";
/// `data.error` / `detail.error`：服务端给的错误标签。
pub(crate) const ERROR_TAG_FIELD: &str = "error";

#[derive(Debug, Deserialize)]
pub(super) struct Envelope {
    #[serde(default)]
    code: Option<i64>,
    #[serde(default)]
    message: Option<String>,
    #[serde(default)]
    data: Option<Value>,
}

/// 一次 UB 请求的原始应答：HTTP 状态和解析得了的 JSON 正文（解析不了为 `None`）。
///
/// REST 路径的调用方要按 HTTP 状态 + 业务码 + `data.error` 一起分流（如 401 里分「缺企业上下文」和
/// 「令牌失效」），所以这里不先解包。
#[derive(Debug, Clone)]
pub(crate) struct UbReply {
    pub http_status: u16,
    pub body: Option<Value>,
}

impl UbReply {
    /// 包络里的业务码；没有包络或没有 `code` 为 `None`。
    pub(crate) fn code(&self) -> Option<i64> {
        self.body.as_ref()?.get(ENVELOPE_CODE)?.as_i64()
    }

    /// 包络里的 `data`；没有为 `None`。
    pub(crate) fn data(&self) -> Option<&Value> {
        self.body.as_ref()?.get(ENVELOPE_DATA)
    }

    /// `data.error`（UB 直出）或 `detail.error`（经 DAB 转出）。
    pub(crate) fn error_tag(&self) -> Option<&str> {
        let body = self.body.as_ref()?;
        [ENVELOPE_DATA, ENVELOPE_DETAIL]
            .iter()
            .filter_map(|field| body.get(*field)?.get(ERROR_TAG_FIELD)?.as_str())
            .next()
    }

    /// 包络里的说明（只给分类兜底用，不转述给用户）。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub(crate) fn message(&self) -> &str {
        self.body
            .as_ref()
            .and_then(|body| body.get(ENVELOPE_MESSAGE))
            .and_then(Value::as_str)
            .unwrap_or_default()
    }

    /// HTTP 2xx 且业务码为 0（或没给业务码）。
    pub(crate) fn succeeded(&self) -> bool {
        (200..300).contains(&self.http_status) && self.code().unwrap_or(code::OK) == code::OK
    }

    /// 按 op 分发的约定解包（见 [`unwrap_envelope`]）。
    pub(crate) fn into_data(self) -> Result<Value, OpError> {
        let envelope = self
            .body
            .and_then(|body| serde_json::from_value::<Envelope>(body).ok());
        unwrap_envelope(self.http_status, envelope)
    }
}

impl UserBackendClient {
    /// 发一次 UB 请求，带上固定请求头。`path` 接在 `ctx.base_url`（`{源站}/api/v1`）后面，以 `/` 开头；
    /// 查询串由调用方拼好（只放非敏感参数）。连不上时回网络层失败（[`OpError::is_network`]）。
    pub(crate) async fn send(
        &self,
        method: Method,
        path: &str,
        token: Option<&str>,
        body: Option<&Value>,
        ctx: &OpContext,
    ) -> Result<UbReply, OpError> {
        if ctx.base_url.is_empty() {
            return Err(OpError::network("backend route unavailable"));
        }
        let url = format!("{}{path}", ctx.base_url.trim_end_matches('/'));
        let mut request = self
            .http
            .request(method, url)
            .header(CONTENT_TYPE_HEADER, CONTENT_TYPE_JSON)
            .header(CLIENT_PLATFORM_HEADER, CLIENT_PLATFORM);
        if let Some(token) = token.filter(|t| !t.is_empty()) {
            let bearer = zeroize::Zeroizing::new(format!("{BEARER_PREFIX}{token}"));
            request = request.header(AUTHORIZATION_HEADER, bearer.as_str());
        }
        if let Some(device_id) = ctx.device_id.as_deref().filter(|d| !d.is_empty()) {
            request = request.header(DEVICE_HEADER, device_id);
        }
        if let Some(body) = body {
            request = request.json(body);
        }

        let response = request
            .send()
            .await
            .map_err(|error| OpError::network(error.to_string()))?;

        let http_status = response.status().as_u16();
        if response.status().is_success() {
            // 鉴权刷新 / 切企业的 UB 响应头也是统一同步的版本号来源（本机触发，不加随机等待）。
            crate::team_sync::note_response_headers(response.headers());
        }
        let raw = response
            .text()
            .await
            .map_err(|error| OpError::network(error.to_string()))?;
        Ok(UbReply {
            http_status,
            body: serde_json::from_str::<Value>(&raw).ok(),
        })
    }
}

/// 解包 `{code, message, data}`。
///
/// 包络缺失时（网关 HTML 错误页、FastAPI 422）用 HTTP 状态码合成业务码，取负值
/// 以免与真实业务码撞号——这与前端 `unwrapEnvelope` 是同一约定。
pub(super) fn unwrap_envelope(
    http_status: u16,
    envelope: Option<Envelope>,
) -> Result<Value, OpError> {
    let Some(envelope) = envelope else {
        return Err(OpError {
            business_code: -(http_status as i64),
            http_status,
            message: format!("HTTP {http_status}"),
        });
    };
    let message = envelope
        .message
        .clone()
        .filter(|m| !m.trim().is_empty())
        .unwrap_or_else(|| format!("HTTP {http_status}"));
    // 强制改密门禁先判：缺 `code` 只带 `data.error` 时也归一到 4223，免得落进「4xx = 凭据被拒」。
    if super::super::password_change_required::envelope_requires_password_change(
        http_status,
        envelope.code,
        envelope.data.as_ref(),
    ) {
        return Err(OpError {
            business_code: code::PASSWORD_CHANGE_REQUIRED,
            http_status,
            message: super::super::password_change_required::tag_message(&message),
        });
    }
    let message = super::super::password_changed::tag_message(envelope.data.as_ref(), message);

    match envelope.code {
        None => {
            if (200..300).contains(&http_status) {
                // 无 code 字段但 HTTP 成功：按裸 data 处理，容忍未上包络的端点。
                Ok(envelope.data.unwrap_or(serde_json::Value::Null))
            } else {
                Err(OpError {
                    business_code: -(http_status as i64),
                    http_status,
                    message,
                })
            }
        }
        Some(code::OK) => Ok(envelope.data.unwrap_or(serde_json::Value::Null)),
        Some(other) => Err(OpError {
            business_code: other,
            http_status,
            message,
        }),
    }
}
