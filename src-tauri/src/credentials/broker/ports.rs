//! broker 的外部依赖接口：凭据轮转（网络侧）与会话持久化落点。

use super::*;

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// 凭据轮转的网络侧依赖。抽成 trait 是为了让 broker 的状态机能在没有真实
/// userbackend 的情况下被完整测试（并发、过期、CAS、失败分类）。
pub trait CredentialRotator: Send + Sync {
    fn refresh<'a>(
        &'a self,
        refresh_token: &'a str,
        ctx: &'a OpContext,
    ) -> BoxFuture<'a, Result<RefreshResult, OpError>>;

    fn switch_company<'a>(
        &'a self,
        user_access: &'a str,
        company_user_uuid: &'a str,
        company_uuid: &'a str,
        ctx: &'a OpContext,
    ) -> BoxFuture<'a, Result<SwitchCompanyResult, OpError>>;

    /// 撤销服务端的该设备 session family。
    ///
    /// 迁移后前端不再持有 refresh token，因此服务端登出**只能**由宿主发起。
    fn logout<'a>(
        &'a self,
        token: &'a str,
        refresh_token: &'a str,
        ctx: &'a OpContext,
    ) -> BoxFuture<'a, Result<(), OpError>>;
}

impl CredentialRotator for crate::credentials::userbackend::UserBackendClient {
    fn refresh<'a>(
        &'a self,
        refresh_token: &'a str,
        ctx: &'a OpContext,
    ) -> BoxFuture<'a, Result<RefreshResult, OpError>> {
        Box::pin(crate::credentials::userbackend::UserBackendClient::refresh(
            self,
            refresh_token,
            ctx,
        ))
    }

    fn switch_company<'a>(
        &'a self,
        user_access: &'a str,
        company_user_uuid: &'a str,
        company_uuid: &'a str,
        ctx: &'a OpContext,
    ) -> BoxFuture<'a, Result<SwitchCompanyResult, OpError>> {
        Box::pin(
            crate::credentials::userbackend::UserBackendClient::switch_company(
                self,
                user_access,
                company_user_uuid,
                company_uuid,
                ctx,
            ),
        )
    }

    fn logout<'a>(
        &'a self,
        token: &'a str,
        refresh_token: &'a str,
        ctx: &'a OpContext,
    ) -> BoxFuture<'a, Result<(), OpError>> {
        Box::pin(crate::credentials::userbackend::UserBackendClient::logout(
            self,
            Some(token),
            Some(refresh_token),
            ctx,
        ))
    }
}

/// 会话持久化落点。
///
/// 单独抽出来是因为 RT 轮转的正确性取决于"新 RT 落盘成功"这一步——它不能被当成
/// best-effort 的旁路。
pub trait SessionSink: Send + Sync {
    /// 原子写入整份会话。返回 `Err` 表示新凭据没有安全落点。
    fn persist(&self, session: &PersistedSession) -> Result<(), String>;
    /// 清除已撤销的会话。失败仅记日志，不阻塞本地登出。
    fn clear(&self);
}

/// 交给 [`SessionSink`] 的会话快照。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PersistedSession {
    pub user_access: String,
    pub refresh_token: String,
    pub username: Option<String>,
    pub refresh_expires_at: Option<String>,
    /// UB 首次登录强制改密标志（Q-91）。落盘是为了重启后恢复会话时仍挡在改密页。
    pub must_change_password: bool,
}

/// 前端登录 / 切企业成功后交给宿主的完整会话。
///
/// 交互式 `login` 仍在前端（要弹 UI、处理实名与企业选择）；一旦交给宿主，后续
/// **全部**轮转由宿主独占，前端不再自己刷新。
#[derive(Debug, Clone)]
pub struct SessionInit {
    /// 形如 `{origin}/api/v1`，用于 userbackend op 分发。
    pub base_url: String,
    /// userbackend 源站，透传给 Sidecar。
    pub backend_url: String,
    /// DAB 源站。
    pub agent_backend_url: String,
    pub device_id: String,
    pub user_uuid: String,
    pub username: Option<String>,
    pub user_access: String,
    pub refresh_token: String,
    /// 登录时确定的 refresh session 固定截止时间；token 轮转不得延长它。
    pub refresh_expires_at: Option<String>,
    /// 企业 token。个人上下文留空。
    pub enterprise_access: String,
    /// 空串表示个人上下文。
    pub company_uuid: String,
    /// `switch_company` 所需的成员标识。企业上下文下必须提供，否则无法续期。
    pub company_user_uuid: String,
    /// 登录响应里的 `must_change_password`（Q-91）。为真时只有改密等少数 op 可用。
    pub must_change_password: bool,
}
