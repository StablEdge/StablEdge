//! `credential_*` 命令的入参与返回形状：会话移交 payload、会话展示 view、一次性 token view。
//!
//! 只放序列化契约与从 broker 快照到 view 的映射；命令本身在 `credentials.rs`。

use crate::credentials::CredentialSnapshot;
use serde::{Deserialize, Serialize};
use specta::Type;

#[derive(Debug, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CredentialSessionPayload {
    /// 形如 `{origin}/api/v1`，用于 userbackend op 分发。
    pub base_url: String,
    /// userbackend 源站，透传给 Sidecar。
    pub backend_url: String,
    /// DAB 源站。
    pub agent_backend_url: String,
    pub user_uuid: String,
    pub username: Option<String>,
    /// user-first access token。
    pub user_access: String,
    pub refresh_token: String,
    /// 登录时由 userbackend 确定的 refresh session 固定截止时间。
    pub refresh_expires_at: Option<String>,
    /// 企业 access token；个人上下文留空。
    pub enterprise_access: Option<String>,
    /// 空 / 缺省表示个人上下文。
    pub company_uuid: Option<String>,
    /// 企业上下文续期所需的成员标识。企业上下文下必填。
    pub company_user_uuid: Option<String>,
    /// 登录响应里的 `must_change_password`（Q-91 首次登录强制改密）。缺省按 false，兼容旧前端与旧会话。
    #[serde(default)]
    pub must_change_password: bool,
}

#[derive(Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CredentialSessionView {
    pub auth_context_id: String,
    pub generation: u64,
    pub user_uuid: String,
    pub username: Option<String>,
    pub company_uuid: String,
    pub backend_url: String,
    pub agent_backend_url: String,
    pub token_expires_at: i64,
    /// 宿主持有的「需要改密」标志。为真时前端必须停在改密页；多窗口 / 重载都以它为准。
    pub must_change_password: bool,
}

impl From<CredentialSnapshot> for CredentialSessionView {
    fn from(snapshot: CredentialSnapshot) -> Self {
        Self {
            auth_context_id: snapshot.auth_context_id,
            generation: snapshot.generation,
            user_uuid: snapshot.user_uuid,
            username: snapshot.username,
            company_uuid: snapshot.company_uuid,
            backend_url: snapshot.backend_url,
            agent_backend_url: snapshot.agent_backend_url,
            token_expires_at: snapshot.token_expires_at,
            must_change_password: snapshot.must_change_password,
        }
    }
}

/// 前端发 REST 请求时取用的一次性凭据视图。
///
/// 不含 refresh token——前端永远不需要它，也不应该能拿到它。
#[derive(Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CredentialTokenView {
    pub token: String,
    pub auth_context_id: String,
    pub generation: u64,
    pub company_uuid: String,
    pub expires_at: i64,
}
