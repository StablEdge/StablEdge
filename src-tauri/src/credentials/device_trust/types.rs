//! `credential_device_trust_op` 的入参与返回形状（经 specta 导出到 `src/generated/commands.ts`）。

use serde::{Deserialize, Serialize};
use specta::Type;

/// 经宿主转发的 UB op。只有这三种：`login` / `change_password` 要带受信设备凭证，
/// `logout` 要按「是否全部登出」决定删不删本机凭证。其余 op 仍由前端直连。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum DeviceTrustOp {
    Login,
    ChangePassword,
    Logout,
}

/// UB `op` 字段的线上取值。
const OP_LOGIN: &str = "login";
const OP_CHANGE_PASSWORD: &str = "change_password";
const OP_LOGOUT: &str = "logout";

impl DeviceTrustOp {
    pub fn wire_name(self) -> &'static str {
        match self {
            Self::Login => OP_LOGIN,
            Self::ChangePassword => OP_CHANGE_PASSWORD,
            Self::Logout => OP_LOGOUT,
        }
    }

    /// 契约 §4：只有 `login` 与 `change_password` 带 `X-Device-Trust`，其余一律不带。
    pub fn carries_trust(self) -> bool {
        matches!(self, Self::Login | Self::ChangePassword)
    }
}

/// 前端交给宿主转发的一次 op 调用。
///
/// 故意不派生 `Debug`：`payload` 里有密码，不能有任何途径被整份打进日志。
#[derive(Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DeviceTrustOpRequest {
    /// 形如 `{origin}/api/v1`，与前端 `apiClient.baseUrl` 同源。凭证按它的源站隔离。
    pub base_url: String,
    pub op: DeviceTrustOp,
    /// op 的业务字段（不含 `op`）。宿主会剔除 `client_type`：桌面绝不能发它（会触发实名门禁 4506）。
    pub payload: serde_json::Value,
    /// user-first access token；`login` 不传。
    pub token: Option<String>,
    pub device_id: Option<String>,
    /// 当前账号的 user_uuid（`change_password` / `logout` 用来定位凭证）。缺省时宿主取已安装会话的账号。
    pub user_uuid: Option<String>,
}

/// 转发结果。与前端直连时拿到的三样东西一致（状态码、body、两个响应头），只是 body 里的
/// 受信设备凭证字段已被宿主剔除。
#[derive(Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DeviceTrustOpResponse {
    /// 请求没走到服务端时为 `0`，此时看 `network_error`。
    pub http_status: u16,
    /// 响应 body；不是 JSON（网关 HTML 错误页等）时为 `null`。
    pub body: Option<serde_json::Value>,
    /// `Retry-After` 响应头（4222 锁定倒计时用）。
    pub retry_after: Option<String>,
    /// `x-request-id` 响应头（只进日志）。
    pub request_id: Option<String>,
    /// 网络层失败的说明；前端据此按「没走到服务端」处理（业务码 0，走退避而不是踢回登录页）。
    pub network_error: Option<String>,
}

impl DeviceTrustOpResponse {
    pub fn network(message: impl Into<String>) -> Self {
        Self {
            http_status: 0,
            body: None,
            retry_after: None,
            request_id: None,
            network_error: Some(message.into()),
        }
    }
}
