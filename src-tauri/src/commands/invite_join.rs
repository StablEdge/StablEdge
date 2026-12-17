//! `credential_invite_op`：图形版登录页「该账号尚未加入任何企业」报错条上的「输入邀请码」入口
//! （支5c，Q-266 甲：邀请码加入由宿主实现一次，终端与图形版都接）。
//!
//! 薄入口：查邀请、用码加入的 HTTP 与业务码分流全在宿主核心 [`crate::credentials::userbackend_invite`]
//! （终端桥 `auth.invite.lookup` / `auth.join_with_code` 用的同一份）。图形版没有企业时不把这次登录移交
//! 宿主，所以 user-first 令牌与 `baseUrl` 由前端随请求带来；`baseUrl` 只放行已登记的 UB 源站
//! （`credentials::origin_allowlist`，不在名单上报 `CREDENTIAL_ORIGIN_NOT_REGISTERED`、不发请求）。
//! 加入后不在这里接着登录：原有登录流程不变，前端提示用户重新登录。

use serde::{Deserialize, Serialize};
use serde_json::Value;
use specta::Type;
use zeroize::Zeroizing;

use crate::commands::error::{CommandResult, SerializableError};
use crate::credentials::origin_allowlist::ensure_registered_ub_origin;
use crate::credentials::userbackend::OpContext;
use crate::credentials::userbackend_invite::{self as invite, JoinError};
use crate::credentials::UserBackendClient;

/// 这次做哪一步：`lookup` 查邀请（不要鉴权，回白名单字段），`join` 用码加入（要 user-first 令牌）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum InviteStep {
    Lookup,
    Join,
}

/// 前端交来的一次请求。
///
/// 故意不派生 `Debug`：`token` 与邀请码不能有任何途径被整份打进日志。
#[derive(Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct InviteOpRequest {
    /// 形如 `{origin}/api/v1`，与前端 `apiClient.baseUrl` 同源。
    pub base_url: String,
    pub step: InviteStep,
    /// 用户的原始输入：邀请码，或带 `invite_code` / `token` 查询参数的邀请链接。
    pub code: String,
    /// user-first access token；`lookup` 不用。
    pub token: Option<String>,
    pub device_id: Option<String>,
}

/// 结果：`lookup` 填 `invite`，`join` 填 `joinStatus`（`joined` / `already_member` / `pending_approval`）。
#[derive(Debug, Clone, Default, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct InviteOpResponse {
    pub invite: Option<Value>,
    pub join_status: Option<String>,
}

/// 查邀请或用码加入。失败时 `code` 是宿主核心的 `AUTH_JOIN_*`（`message` 同码，不转述服务端原话）；
/// 只有网络层失败标 `retryable`。
#[tauri::command]
#[specta::specta]
pub async fn credential_invite_op(request: InviteOpRequest) -> CommandResult<InviteOpResponse> {
    ensure_registered_ub_origin(&request.base_url)?;
    let code = Zeroizing::new(request.code);
    let token = Zeroizing::new(request.token.unwrap_or_default());
    let ctx = OpContext {
        base_url: request.base_url,
        device_id: request.device_id.filter(|id| !id.is_empty()),
    };
    let client = UserBackendClient::new();
    match request.step {
        InviteStep::Lookup => {
            let invite = invite::lookup(&client, &ctx, &code)
                .await
                .map_err(command_error)?;
            Ok(InviteOpResponse {
                invite: Some(invite),
                join_status: None,
            })
        }
        InviteStep::Join if token.is_empty() => Err(command_error(JoinError {
            code: invite::codes::AUTH_REQUIRED,
        })),
        InviteStep::Join => {
            let outcome = invite::join(&client, &ctx, &token, &code)
                .await
                .map_err(command_error)?;
            Ok(InviteOpResponse {
                invite: None,
                join_status: Some(outcome.status().to_owned()),
            })
        }
    }
}

fn command_error(error: JoinError) -> SerializableError {
    if error.retryable() {
        SerializableError::retryable(error.code, error.code)
    } else {
        SerializableError::new(error.code, error.code)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn request_deserializes_camel_case_fields_and_snake_case_step() {
        let request: InviteOpRequest = serde_json::from_value(json!({
            "baseUrl": "https://ub.example.com/api/v1",
            "step": "join",
            "code": "ABC123",
            "token": "access",
            "deviceId": "device-1",
        }))
        .expect("request shape");
        assert_eq!(request.step, InviteStep::Join);
        assert_eq!(request.base_url, "https://ub.example.com/api/v1");
        assert_eq!(request.token.as_deref(), Some("access"));
        assert_eq!(request.device_id.as_deref(), Some("device-1"));
    }

    #[test]
    fn lookup_request_may_omit_token_and_device() {
        let request: InviteOpRequest = serde_json::from_value(json!({
            "baseUrl": "https://ub.example.com/api/v1",
            "step": "lookup",
            "code": "ABC123",
        }))
        .expect("lookup shape");
        assert_eq!(request.step, InviteStep::Lookup);
        assert!(request.token.is_none());
        assert!(request.device_id.is_none());
    }

    #[test]
    fn unknown_steps_are_rejected() {
        let result = serde_json::from_value::<InviteOpRequest>(json!({
            "baseUrl": "https://ub.example.com/api/v1",
            "step": "leave",
            "code": "ABC123",
        }));
        assert!(result.is_err());
    }

    #[test]
    fn response_serializes_camel_case() {
        let response = InviteOpResponse {
            invite: None,
            join_status: Some(invite::JoinOutcome::PendingApproval.status().to_owned()),
        };
        assert_eq!(
            serde_json::to_value(response).unwrap(),
            json!({ "invite": null, "joinStatus": "pending_approval" })
        );
    }

    #[test]
    fn only_network_failures_are_retryable_and_messages_carry_only_the_code() {
        let network = command_error(JoinError {
            code: invite::codes::NETWORK,
        });
        assert!(network.retryable);
        assert_eq!(network.message, invite::codes::NETWORK);
        let invalid = command_error(JoinError {
            code: invite::codes::INVITE_INVALID,
        });
        assert!(!invalid.retryable);
        assert_eq!(invalid.code, invite::codes::INVITE_INVALID);
    }

    #[tokio::test]
    async fn unregistered_origins_are_refused_before_any_request() {
        let request = InviteOpRequest {
            base_url: "https://not-registered.invalid/api/v1".to_owned(),
            step: InviteStep::Lookup,
            code: "ABC123".to_owned(),
            token: None,
            device_id: None,
        };
        let error = credential_invite_op(request).await.unwrap_err();
        assert_eq!(
            error.code,
            crate::credentials::codes::CREDENTIAL_ORIGIN_NOT_REGISTERED
        );
    }
}
