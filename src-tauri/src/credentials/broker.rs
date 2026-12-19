//! 宿主权威凭据 broker。
//!
//! # 为什么需要它
//!
//! 旧设计里凭据是"前端刷新 → 异步推给宿主 → 异步推给 Sidecar"的广播值。三段之
//! 间没有 happens-before，因此存在一个无法通过调参消除的窗口：Sidecar 手里的
//! token 可能比宿主旧、宿主可能比前端旧，而发流路径并不等待推送落地。表现就是
//! "流到一半偶发 401"。
//!
//! 本模块把凭据从广播值改成**按需签发的租约**：宿主是唯一权威，Sidecar 在每次
//! 访问 DAB 前同步申请租约，宿主保证返回的租约满足调用方要求的最小 TTL，否则
//! 返回结构化失败。凭据不再"过期"，因为没人再持有它过夜。
//!
//! # 不变量
//!
//! 1. 网络 IO 永不持有状态锁；状态写入永不做网络 IO。
//! 2. 读者只会看到**完整的**旧会话或**完整的**新会话，不存在 access 已换、
//!    refresh 未换的中间态。
//! 3. 续期是 single-flight：并发 N 个请求最多触发一次 refresh。
//! 4. 签发失败时**绝不**回退返回旧 token。
//! 5. RT 轮转后立即持久化；持久化失败即视为会话失效，而不是继续用内存里的新 RT。

use super::jwt;
use super::lease::{CredentialLease, LeaseError};
use super::userbackend::{OpContext, OpError, RefreshResult, SwitchCompanyResult};
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use tokio::sync::{Mutex, RwLock};

mod invalidation;
mod password_gate;
mod ports;
mod renewal;
mod session;

pub use ports::{CredentialRotator, PersistedSession, SessionInit, SessionSink};
use renewal::ObserveOnly;
pub use session::{CredentialSnapshot, LeaseRequest, TokenScope};

/// 用户 token 剩余寿命低于该值就顺带刷新。
///
/// 存在意义不是"提前刷新"（那是旧方案的思路），而是避免刚换到的 user token 在
/// 紧接着的 `switch_company` 调用途中过期，导致一次必然失败的往返。
const USER_TOKEN_RENEW_MARGIN_SECS: i64 = 60;

/// 租约默认最小 TTL。一次 DAB 建流 + 首帧的合理上界。
pub const DEFAULT_MINIMUM_TTL_SECS: i64 = 120;

/// 允许调用方要求的最大 TTL。
///
/// 上限的作用是防止调用方要求一个比 token 本身寿命还长的 TTL——那样每次都会触发
/// 一次注定无法满足的刷新，把 broker 变成刷新风暴发生器。
const MAX_MINIMUM_TTL_SECS: i64 = 600;

#[derive(Debug, Clone)]
struct BrokerSession {
    auth_context_id: String,
    generation: u64,
    base_url: String,
    backend_url: String,
    agent_backend_url: String,
    device_id: String,
    user_uuid: String,
    username: Option<String>,
    user_access: String,
    user_expires_at: i64,
    refresh_token: String,
    refresh_expires_at: Option<String>,
    enterprise_access: String,
    enterprise_expires_at: i64,
    company_uuid: String,
    company_user_uuid: String,
    /// UB 首次登录强制改密标志（Q-91）。由宿主持有，多窗口 / 重载都绕不过。
    must_change_password: bool,
}

pub struct CredentialBroker {
    session: RwLock<Option<BrokerSession>>,
    /// 续期串行化。持有它的临界区**包含**网络 IO，因此绝不能与 `session` 的写锁
    /// 嵌套持有（见模块级不变量 1）。
    renew_lock: Mutex<()>,
    /// 全进程单调递增，跨 install / 撤销都不回退。租约的新旧比较只认它。
    generation: AtomicU64,
    rotator: Arc<dyn CredentialRotator>,
    sink: Arc<dyn SessionSink>,
    /// 被服务端判死（他处改密）的 `auth_context_id`，见 [`invalidation`]。
    invalidated: std::sync::Mutex<Option<String>>,
}

impl CredentialBroker {
    pub fn new(rotator: Arc<dyn CredentialRotator>, sink: Arc<dyn SessionSink>) -> Self {
        Self {
            session: RwLock::new(None),
            renew_lock: Mutex::new(()),
            generation: AtomicU64::new(0),
            invalidated: std::sync::Mutex::new(None),
            rotator,
            sink,
        }
    }

    fn next_generation(&self) -> u64 {
        self.generation.fetch_add(1, Ordering::SeqCst) + 1
    }

    /// 安装一份新会话（登录成功、切换企业、恢复持久化会话）。
    ///
    /// 返回新的 `auth_context_id`。调用方在切账号 / 切企业时应当用**旧**上下文 ID
    /// 取消仍在运行的流——否则长任务的后续轮次会带着旧语境申请续租，被拒后以错误
    /// 收场，用户看到的是"任务莫名失败"而不是"任务已随切换停止"。
    /// 只给不看落盘结果的测试用；产品代码走 [`Self::install_session_reporting_persist`]。
    #[cfg(test)]
    pub async fn install_session(&self, init: SessionInit) -> String {
        self.install_session_reporting_persist(init).await.0
    }

    /// 同上，另交回会话落盘的结果：Linux 上存不下来就拒绝登录（免得重启后悄悄掉回登录页）。
    pub async fn install_session_reporting_persist(
        &self,
        init: SessionInit,
    ) -> (String, Result<(), String>) {
        let auth_context_id = uuid::Uuid::new_v4().to_string();
        let generation = self.next_generation();
        let session = BrokerSession {
            auth_context_id: auth_context_id.clone(),
            generation,
            base_url: init.base_url,
            backend_url: init.backend_url,
            agent_backend_url: init.agent_backend_url,
            device_id: init.device_id,
            user_uuid: init.user_uuid,
            username: init.username,
            user_expires_at: jwt::expires_at(&init.user_access),
            user_access: init.user_access,
            refresh_token: init.refresh_token,
            refresh_expires_at: init.refresh_expires_at,
            enterprise_expires_at: jwt::expires_at(&init.enterprise_access),
            enterprise_access: init.enterprise_access,
            company_uuid: init.company_uuid,
            company_user_uuid: init.company_user_uuid,
            must_change_password: init.must_change_password,
        };
        let persisted = self.sink.persist(&session.persisted());
        if let Err(error) = &persisted {
            tracing::warn!("credential session persist failed on install: {error}");
        }
        tracing::info!(
            "credential session installed ctx={} gen={} company={} token_fp={}",
            short(&auth_context_id),
            generation,
            short(&session.company_uuid),
            jwt::fingerprint(session.effective_token()),
        );
        let required = session.must_change_password;
        let previous = self.session.write().await.replace(session);
        self.clear_invalidation();
        // 只在翻转时广播：续登录 / 切企业重装同一个值不应让其它窗口重复跳转。
        if previous.is_some_and(|old| old.must_change_password) != required {
            super::password_change_event::emit(
                required,
                super::password_change_event::SOURCE_INSTALL,
            );
        }
        (auth_context_id, persisted)
    }

    /// 撤销当前会话。返回被撤销的 `auth_context_id`（本就未登录时为 `None`）。
    ///
    /// `notify_server` 为真时同时撤销服务端的该设备 session family。本地撤销**先于**
    /// 且**不依赖**远端调用：网络失败不能把用户困在已登出的界面里。
    pub async fn revoke(&self, reason: &str, notify_server: bool) -> Option<String> {
        let previous = self.session.write().await.take();
        self.clear_invalidation();
        // 撤销也占一个 generation：任何仍在网络 IO 途中的续期在提交时会发现
        // 上下文已变而丢弃结果，不会把凭据写回一个已登出的宿主。
        self.next_generation();
        self.sink.clear();
        let session = previous?;
        tracing::info!(
            "credential session revoked ctx={} reason={reason}",
            short(&session.auth_context_id)
        );
        if notify_server && !session.refresh_token.is_empty() {
            let ctx = session.op_context();
            if let Err(error) = self
                .rotator
                .logout(session.effective_token(), &session.refresh_token, &ctx)
                .await
            {
                // 服务端 session family 未撤销是安全事件，但本地已经登出，重试也没有
                // 凭据可用了——只能记录。
                tracing::warn!("server-side logout failed: {error}");
            }
        }
        Some(session.auth_context_id)
    }

    /// Account-switch fence for all previously issued leases. A session already
    /// switched to the target user/company is retained, but receives a new broker
    /// generation; a mismatched session is revoked locally before scope publication.
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub async fn rebind_account_scope(&self, user_id: &str, tenant_id: &str) {
        let mut guard = self.session.write().await;
        let generation = self.next_generation();
        match guard.as_mut() {
            Some(session)
                if session.user_uuid == user_id
                    && (session.company_uuid == tenant_id
                        || tenant_id == crate::security::principal::PERSONAL_TENANT) =>
            {
                session.generation = generation;
                if let Err(error) = self.sink.persist(&session.persisted()) {
                    tracing::warn!("credential session persist failed on scope rebind: {error}");
                }
            }
            Some(_) => {
                *guard = None;
                self.clear_invalidation();
                self.sink.clear();
            }
            None => {}
        }
    }

    pub async fn snapshot(&self) -> Option<CredentialSnapshot> {
        self.session
            .read()
            .await
            .as_ref()
            .map(|session| CredentialSnapshot {
                auth_context_id: session.auth_context_id.clone(),
                generation: session.generation,
                base_url: session.base_url.clone(),
                user_uuid: session.user_uuid.clone(),
                username: session.username.clone(),
                company_uuid: session.company_uuid.clone(),
                backend_url: session.backend_url.clone(),
                agent_backend_url: session.agent_backend_url.clone(),
                token_expires_at: session.effective_expires_at(),
                must_change_password: session.must_change_password,
            })
    }

    /// 把当前会话切到另一家企业，返回切换后的快照。
    ///
    /// 由宿主执行而非前端，是因为切企业需要一份有效的 user-first token，而 refresh
    /// token 只在宿主手里——前端拿不到它，也就无法在 user token 恰好过期时完成切换。
    ///
    /// 与 `ensure_lease` 共用同一把续期锁：切企业和续期都在改写同一份会话，并发跑会
    /// 让"用哪个企业的 token"变得不确定。
    pub async fn switch_company(
        &self,
        company_user_uuid: &str,
        company_uuid: &str,
    ) -> Result<CredentialSnapshot, LeaseError> {
        if company_user_uuid.trim().is_empty() {
            return Err(LeaseError::SessionInvalid(
                "companyUserUuid is required to switch company".to_string(),
            ));
        }
        let _renew = self.renew_lock.lock().await;

        let mut working = {
            let guard = self.session.read().await;
            guard.as_ref().ok_or(LeaseError::NotAuthenticated)?.clone()
        };
        self.ensure_not_invalidated(&working.auth_context_id)?;
        // 换企业 token 的 `switch_company` 不在改密放行列表里，先拒，免得清掉旧企业 token 后才被 403。
        password_gate::check_password_gate(&working, TokenScope::Effective)?;
        let baseline = working.clone();
        working.company_user_uuid = company_user_uuid.to_string();
        working.company_uuid = company_uuid.to_string();
        // 先作废旧企业 token：万一后续 `renew` 提前返回，也不能让调用方拿到一份
        // 指向旧企业的凭据。
        working.enterprise_access = String::new();
        working.enterprise_expires_at = 0;

        self.commit(&baseline, &mut working, ObserveOnly::RefreshOnly)
            .await?;
        // 立刻换取新企业 token，让"切企业成功"这件事在返回时就已经为真，而不是留给
        // 下一次发流去发现失败。
        self.renew(working, DEFAULT_MINIMUM_TTL_SECS, TokenScope::Effective)
            .await?;
        self.snapshot().await.ok_or(LeaseError::NotAuthenticated)
    }
}

/// 标识的短摘要。日志与错误消息里只出现它，不出现完整 ID 或 token。
fn short(value: &str) -> String {
    if value.is_empty() {
        return "-".to_string();
    }
    value.chars().take(8).collect()
}

#[cfg(test)]
mod tests;
