//! userbackend `op` 分发的宿主侧客户端（`POST {base_url}/users`）。
//!
//! 与前端 [`src/api/auth/userBackend.ts`] 同一契约：宿主只负责运行期轮转
//! （`refresh` / `switch_company` / `logout`），交互式 `login` 仍在前端。契约见 `docs/跨仓协作/企业端登录联调.md`：所有用户域操作打同一路径，靠请求体
//! 的 `op` 字段分发，响应统一包络 `{code, message, data}`。

use std::time::Duration;

#[path = "userbackend_http.rs"]
mod http;
pub(crate) use http::UbReply;
#[cfg(test)]
use http::{unwrap_envelope, Envelope};

/// 用户域 `op` 分发的路径（接在 `{源站}/api/v1` 后面）。
const OP_PATH: &str = "/users";

/// userbackend 业务码。与前端 `USER_BACKEND_CODE` 同源，改动需同步两处。
pub mod code {
    pub const OK: i64 = 0;
    /// refresh token 无效 / 过期 / 已注销 / 用户已停用。
    pub const REFRESH_INVALID: i64 = 4219;
    /// refresh token 重放（已轮换过）；服务端撤销整条 family，视为会话被盗用。
    pub const REFRESH_REPLAYED: i64 = 4220;
    /// 他处改密 / 管理员重置密码，会话已被撤销（`data.error=PASSWORD_CHANGED`）。
    pub const REFRESH_PASSWORD_CHANGED: i64 = 4221;
    /// 首次登录强制改密门禁（Q-91）：HTTP 403，`data.error=PASSWORD_CHANGE_REQUIRED`。会话仍有效，
    /// 不是凭据被拒。与前端 `USER_BACKEND_CODE`、Sidecar `PASSWORD_CHANGE_REQUIRED_CODE` 同源，TS/Py 三处同改。
    pub const PASSWORD_CHANGE_REQUIRED: i64 = 4223;
}

/// 单次 op 调用的失败。
///
/// `business_code` 是分流依据，`http_status` 仅供日志（实名未过 `4506`+403、重放 `4220`+401）。
#[derive(Debug, Clone, thiserror::Error)]
#[error("userbackend op failed: code={business_code} status={http_status}: {message}")]
pub struct OpError {
    /// `0` 表示请求没走到服务端（网络层失败），负值是用 HTTP 状态码合成的。
    pub business_code: i64,
    pub http_status: u16,
    pub message: String,
}

impl OpError {
    fn network(message: impl Into<String>) -> Self {
        Self {
            business_code: 0,
            http_status: 0,
            message: message.into(),
        }
    }

    /// refresh 凭据确定失效（含重放、改密）：刷新无用，必须重新登录，不能退避重试。
    pub fn is_refresh_rejected(&self) -> bool {
        use code::{REFRESH_INVALID, REFRESH_PASSWORD_CHANGED, REFRESH_REPLAYED};
        matches!(
            self.business_code,
            REFRESH_INVALID | REFRESH_REPLAYED | REFRESH_PASSWORD_CHANGED
        )
    }

    /// UB 强制改密门禁的拒绝（403 + 4223，Q-91）。必须先于 [`Self::is_client_rejected`] 判定：
    /// 它也是 4xx，但会话仍然有效，当成凭据被拒会把用户踢回登录页。
    pub fn is_password_change_required(&self) -> bool {
        self.http_status == super::password_change_required::HTTP_FORBIDDEN
            && self.business_code == code::PASSWORD_CHANGE_REQUIRED
    }

    /// 请求没走到服务端。这类失败**必须**当临时故障处理而不是踢回登录页。
    pub fn is_network(&self) -> bool {
        self.business_code == 0 && self.http_status == 0
    }

    /// 服务端明确拒绝了这份凭据（4xx 且非网络层），与"服务端自己出问题"区分。
    pub fn is_client_rejected(&self) -> bool {
        !self.is_network() && (400..500).contains(&self.http_status)
    }
}

/// `op=refresh` 的结果。旧 refresh token 在服务端已立即失效。
#[derive(Debug, Clone)]
pub struct RefreshResult {
    pub access_token: String,
    /// 必须换存这个新值，否则下次刷新会撞 `4220`（重放）。
    pub refresh_token: String,
    /// 响应里的 `must_change_password`（Q-91）。缺字段为 `None`：不改宿主标志。
    pub must_change_password: Option<bool>,
}

/// `op=switch_company` 的结果。
#[derive(Debug, Clone)]
pub struct SwitchCompanyResult {
    pub access_token: String,
    pub company_uuid: String,
}

/// 一次 op 调用的语境。
#[derive(Debug, Clone)]
pub struct OpContext {
    /// 形如 `{origin}/api/v1`。
    pub base_url: String,
    pub device_id: Option<String>,
}

/// userbackend op 分发客户端。
#[derive(Clone)]
pub struct UserBackendClient {
    http: reqwest::Client,
}

impl Default for UserBackendClient {
    fn default() -> Self {
        Self::new()
    }
}

impl UserBackendClient {
    pub fn new() -> Self {
        // 超时必须有界：凭据续期挂在发流的关键路径上，宁可以 Transient 失败让
        // 用户重试，也不能让一条流无限等下去。
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(15))
            .connect_timeout(Duration::from_secs(8))
            .build()
            .unwrap_or_default();
        Self { http }
    }

    async fn call_op(
        &self,
        op: &str,
        payload: serde_json::Value,
        token: Option<&str>,
        ctx: &OpContext,
    ) -> Result<serde_json::Value, OpError> {
        let mut body = match payload {
            serde_json::Value::Object(map) => map,
            _ => serde_json::Map::new(),
        };
        body.insert("op".to_string(), serde_json::Value::String(op.to_string()));
        let body = serde_json::Value::Object(body);
        self.send(reqwest::Method::POST, OP_PATH, token, Some(&body), ctx)
            .await?
            .into_data()
    }

    /// 用户域 `op` 列出本人的企业（`op=companies`，user-first token）→ `data`（`{items}`）。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub async fn companies(
        &self,
        user_access: &str,
        ctx: &OpContext,
    ) -> Result<serde_json::Value, OpError> {
        self.call_op("companies", serde_json::json!({}), Some(user_access), ctx)
            .await
    }

    /// 用户域 `op` 取本人资料（`op=me`，user-first token）→ `data`（`{user, auth_status, …}`）。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub async fn me(
        &self,
        user_access: &str,
        ctx: &OpContext,
    ) -> Result<serde_json::Value, OpError> {
        self.call_op("me", serde_json::json!({}), Some(user_access), ctx)
            .await
    }

    /// 用 refresh token 换新的 user-first access token。
    ///
    /// 不带 access token（旧的可能已过期）。成功后旧 refresh 立即失效。
    pub async fn refresh(
        &self,
        refresh_token: &str,
        ctx: &OpContext,
    ) -> Result<RefreshResult, OpError> {
        let data = self
            .call_op(
                "refresh",
                serde_json::json!({ "refresh_token": refresh_token }),
                None,
                ctx,
            )
            .await?;
        let access_token = string_field(&data, "access_token");
        let rotated = string_field(&data, "refresh_token");
        if access_token.is_empty() || rotated.is_empty() {
            return Err(OpError {
                business_code: -1,
                http_status: 200,
                message: "refresh response missing access_token or refresh_token".to_string(),
            });
        }
        Ok(RefreshResult {
            access_token,
            refresh_token: rotated,
            must_change_password: data
                .get(super::password_change_required::RESPONSE_FLAG_FIELD)
                .and_then(serde_json::Value::as_bool),
        })
    }

    /// 用 user-first access token 换指定企业的企业 token。
    ///
    /// 必须传 user-first token；企业 token 会被服务端以 401 "user-first token
    /// required" 拒绝。
    pub async fn switch_company(
        &self,
        user_access: &str,
        company_user_uuid: &str,
        company_uuid: &str,
        ctx: &OpContext,
    ) -> Result<SwitchCompanyResult, OpError> {
        let mut payload = serde_json::json!({ "company_user_uuid": company_user_uuid });
        if !company_uuid.is_empty() {
            payload["company_uuid"] = serde_json::Value::String(company_uuid.to_string());
        }
        let data = self
            .call_op("switch_company", payload, Some(user_access), ctx)
            .await?;
        let access_token = string_field(&data, "access_token");
        let resolved = data
            .get("company")
            .map(|company| string_field(company, "uuid"))
            .unwrap_or_default();
        if access_token.is_empty() {
            return Err(OpError {
                business_code: -1,
                http_status: 200,
                message: "switch-company response missing access_token".to_string(),
            });
        }
        Ok(SwitchCompanyResult {
            access_token,
            company_uuid: if resolved.is_empty() {
                company_uuid.to_string()
            } else {
                resolved
            },
        })
    }

    /// 撤销该设备的 session family。失败不阻塞本地登出。
    pub async fn logout(
        &self,
        token: Option<&str>,
        refresh_token: Option<&str>,
        ctx: &OpContext,
    ) -> Result<(), OpError> {
        let payload = match refresh_token.filter(|t| !t.is_empty()) {
            Some(rt) => serde_json::json!({ "refresh_token": rt }),
            None => serde_json::json!({}),
        };
        self.call_op("logout", payload, token, ctx)
            .await
            .map(|_| ())
    }
}

fn string_field(value: &serde_json::Value, key: &str) -> String {
    value
        .get(key)
        .and_then(serde_json::Value::as_str)
        .unwrap_or_default()
        .to_string()
}

#[cfg(test)]
#[path = "userbackend_tests.rs"]
mod tests;
