//! 本月额度（N6）的宿主客户端：向 UB 取桌面权益里的额度快照，以及网页端充值页地址。终端桥
//! （`tui_bridge::account_billing`）和以后的其他入口共用这一份分流，不各写一遍。
//!
//! # 令牌与续期
//!
//! 每次请求现取 broker 租约（不缓存 token）：权益用企业 token（[`TokenScope::Effective`]，同图形版
//! `getEnterprise`），充值配置用 user-first token（[`TokenScope::UserFirst`]，同图形版
//! `personalPayment.ts`）。401 分三种：
//! - 缺企业上下文（`data.error` / `detail.error` = `ENTERPRISE_CONTEXT_REQUIRED`，过渡期另认原文）：
//!   个人上下文本来就没有企业额度，**不续期、不登出**，回 [`codes::wire::ENTERPRISE_CONTEXT_REQUIRED`]；
//! - 他处改密（`PASSWORD_CHANGED`）：会话已撤销，不续期，回 [`codes::wire::AUTH_REQUIRED`]；
//! - 其余是令牌失效：绑定被拒那份的登录上下文续期**一次**（有效期取上限）再发；续到的还是同一份
//!   就不重发，再被拒回 `AUTH_REQUIRED`。
//!
//! 403 + 4223（强制改密）照例上报 broker（`password_change_report`），本次报 `FORBIDDEN`。
//! 日志与错误里不带 token。

mod codes;
mod quota;
use futures_util::future::BoxFuture;
use reqwest::Method;
use serde_json::{json, Value};
use zeroize::Zeroizing;

use crate::credentials::userbackend::{OpContext, OpError, UbReply};
use crate::credentials::{
    password_change_report, password_changed, CredentialLease, LeaseError, LeaseRequest,
    TokenScope, UserBackendClient,
};
use codes::{ub, wire};

pub(crate) use codes::quota as quota_fields;
/// 只给终端桥的码表对照测试用（桥码逐字等于这里的码）。
#[cfg(test)]
#[cfg_attr(feature = "me", allow(unused_imports))]
pub(crate) use codes::wire as error_codes;
pub(crate) use quota::quota_view;

/// 一次失败：对外错误码（[`codes::wire`]）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct BillingError {
    pub(crate) code: &'static str,
}

impl BillingError {
    fn of(code: &'static str) -> Self {
        Self { code }
    }

    /// 原样再试可能成功（服务端暂不可用、连不上）。
    pub(crate) fn retryable(&self) -> bool {
        self.code == wire::UNAVAILABLE
    }
}

/// 一次请求用的凭据（从 broker 租约取出需要的几项）。token 丢弃时清零；不实现 `Debug`。
pub(crate) struct Lease {
    token: Zeroizing<String>,
    /// `{UB 源站}/api/v1`。
    base_url: String,
    device_id: String,
    generation: u64,
    auth_context_id: String,
}

impl Lease {
    fn from_credential(lease: CredentialLease) -> Self {
        Self {
            base_url: format!(
                "{}{}",
                lease.backend_url.trim_end_matches('/'),
                codes::API_SUFFIX
            ),
            token: Zeroizing::new(lease.token),
            device_id: lease.device_uuid,
            generation: lease.generation,
            auth_context_id: lease.auth_context_id,
        }
    }

    /// 续租拿到的是不是被拒的那一份（代号和 token 都没变）。
    fn same_as(&self, other: &Self) -> bool {
        self.generation == other.generation && self.token.as_str() == other.token.as_str()
    }

    fn context(&self) -> OpContext {
        OpContext {
            base_url: self.base_url.clone(),
            device_id: Some(self.device_id.clone()).filter(|id| !id.is_empty()),
        }
    }

    #[cfg(test)]
    fn for_tests(token: &str, generation: u64) -> Self {
        Self::from_credential(CredentialLease {
            token: token.to_owned(),
            generation,
            ..CredentialLease::for_tests("https://ub.test")
        })
    }
}

/// 取租约、发请求的两步；测试换成固定应答的实现，不碰真实 broker 和网络。
pub(crate) trait Port: Send + Sync {
    /// `rejected` 为 `None` 是平时取；为被拒那一份时是 401 后续期（绑定它的登录上下文）。
    fn lease<'a>(
        &'a self,
        scope: TokenScope,
        rejected: Option<&'a Lease>,
    ) -> BoxFuture<'a, Result<Lease, LeaseError>>;
    /// `GET {lease.base_url}{path}`。
    fn get<'a>(
        &'a self,
        lease: &'a Lease,
        path: &'a str,
    ) -> BoxFuture<'a, Result<UbReply, OpError>>;
}

/// 生产实现：宿主 broker + [`UserBackendClient::send`]（同一套固定请求头）。
struct BrokerPort {
    client: UserBackendClient,
}

impl Port for BrokerPort {
    fn lease<'a>(
        &'a self,
        scope: TokenScope,
        rejected: Option<&'a Lease>,
    ) -> BoxFuture<'a, Result<Lease, LeaseError>> {
        Box::pin(async move {
            let state = crate::host::try_app_state()
                .ok_or_else(|| LeaseError::Transient(codes::HOST_NOT_READY.to_owned()))?;
            let minimum_ttl_secs = match rejected {
                Some(_) => codes::LEASE_RENEW_TTL_SECS,
                None => codes::LEASE_TTL_SECS,
            };
            let request = LeaseRequest {
                auth_context_id: rejected.map(|lease| lease.auth_context_id.clone()),
                minimum_ttl_secs: Some(minimum_ttl_secs),
                scope,
                ..Default::default()
            };
            let lease = state.credential_broker.ensure_lease(request).await?;
            Ok(Lease::from_credential(lease))
        })
    }

    fn get<'a>(
        &'a self,
        lease: &'a Lease,
        path: &'a str,
    ) -> BoxFuture<'a, Result<UbReply, OpError>> {
        Box::pin(async move {
            let ctx = lease.context();
            self.client
                .send(Method::GET, path, Some(lease.token.as_str()), None, &ctx)
                .await
        })
    }
}

/// 一次应答的分流结果。
enum Verdict {
    Data(Value),
    /// 令牌被拒：可以续期一次。
    TokenRejected,
    Fail(&'static str),
}

/// 401 是不是「缺企业上下文」。
fn enterprise_context_missing(reply: &UbReply) -> bool {
    if reply.error_tag() == Some(codes::ENTERPRISE_CONTEXT_TAG) {
        return true;
    }
    // 过渡兜底（2026-11-30 加；UB 下发 `ENTERPRISE_CONTEXT_REQUIRED` 标签后删掉）：按原文认，
    // `detail` 可能是字符串。
    let detail = reply
        .body
        .as_ref()
        .and_then(|body| body.get(codes::DETAIL_FIELD))
        .and_then(Value::as_str);
    [Some(reply.message()), detail]
        .into_iter()
        .flatten()
        .any(|text| {
            text.trim()
                .eq_ignore_ascii_case(codes::ENTERPRISE_CONTEXT_MESSAGE)
        })
}

fn classify(reply: &UbReply) -> Verdict {
    if reply.succeeded() {
        return Verdict::Data(reply.data().cloned().unwrap_or(Value::Null));
    }
    match reply.code() {
        Some(ub::CONTEXT_UNAVAILABLE) => return Verdict::Fail(wire::FORBIDDEN),
        Some(ub::MODEL_ACCESS_UNAVAILABLE) => return Verdict::Fail(wire::UNAVAILABLE),
        _ => {}
    }
    match reply.http_status {
        codes::HTTP_UNAUTHORIZED if enterprise_context_missing(reply) => {
            Verdict::Fail(wire::ENTERPRISE_CONTEXT_REQUIRED)
        }
        codes::HTTP_UNAUTHORIZED
            if reply.error_tag() == Some(password_changed::ERROR_PASSWORD_CHANGED) =>
        {
            Verdict::Fail(wire::AUTH_REQUIRED)
        }
        codes::HTTP_UNAUTHORIZED => Verdict::TokenRejected,
        codes::HTTP_FORBIDDEN => {
            let raw = reply
                .body
                .as_ref()
                .map(Value::to_string)
                .unwrap_or_default();
            // 命中强制改密门禁时上报 broker；本次仍报无权限。
            password_change_report::rejected(reply.http_status, &raw);
            Verdict::Fail(wire::FORBIDDEN)
        }
        status if codes::HTTP_SERVER_ERRORS.contains(&status) => Verdict::Fail(wire::UNAVAILABLE),
        _ => Verdict::Fail(wire::FAILED),
    }
}

fn from_lease(error: LeaseError) -> BillingError {
    let code = if error.requires_reauth() {
        wire::AUTH_REQUIRED
    } else if password_change_report::is_lease_rejection(&error) {
        wire::FORBIDDEN
    } else {
        wire::UNAVAILABLE
    };
    tracing::debug!(lease_code = error.code(), code, "billing: lease failed");
    BillingError::of(code)
}

/// `send` 只在没走到服务端时失败。
fn from_network(_: OpError) -> BillingError {
    BillingError::of(wire::UNAVAILABLE)
}

/// 取一次 `path` 的 `data`；令牌 401 续期一次（见模块说明）。
async fn fetch(port: &dyn Port, scope: TokenScope, path: &str) -> Result<Value, BillingError> {
    let lease = port.lease(scope, None).await.map_err(from_lease)?;
    let reply = port.get(&lease, path).await.map_err(from_network)?;
    match classify(&reply) {
        Verdict::Data(data) => return Ok(data),
        Verdict::Fail(code) => return Err(BillingError::of(code)),
        Verdict::TokenRejected => {}
    }
    let next = port.lease(scope, Some(&lease)).await.map_err(from_lease)?;
    if next.same_as(&lease) {
        return Err(BillingError::of(wire::AUTH_REQUIRED));
    }
    let reply = port.get(&next, path).await.map_err(from_network)?;
    match classify(&reply) {
        Verdict::Data(data) => Ok(data),
        Verdict::Fail(code) => Err(BillingError::of(code)),
        Verdict::TokenRejected => Err(BillingError::of(wire::AUTH_REQUIRED)),
    }
}

fn broker_port() -> BrokerPort {
    BrokerPort {
        client: UserBackendClient::new(),
    }
}

/// 本月额度：`{quota}`（归一后的快照，见 [`quota_view`]；服务端没给或形状不对为 `null`）。
pub(crate) async fn entitlement() -> Result<Value, BillingError> {
    entitlement_with(&broker_port()).await
}

async fn entitlement_with(port: &dyn Port) -> Result<Value, BillingError> {
    let data = fetch(port, TokenScope::Effective, codes::ENTITLEMENT_PATH).await?;
    let quota = data
        .get(quota_fields::QUOTA)
        .and_then(quota_view)
        .unwrap_or(Value::Null);
    Ok(json!({ quota_fields::QUOTA: quota }))
}

/// 网页端充值页：个人充值配置（user-first token）里的 `web_recharge_url`，是 https 就原样返回，
/// 不是或没给回 [`codes::wire::RECHARGE_URL_UNCONFIGURED`]（不拿别的地址兜底）。
pub(crate) async fn recharge_url() -> Result<String, BillingError> {
    recharge_url_with(&broker_port()).await
}

async fn recharge_url_with(port: &dyn Port) -> Result<String, BillingError> {
    let data = fetch(port, TokenScope::UserFirst, codes::RECHARGE_CONFIG_PATH).await?;
    data.get(codes::WEB_RECHARGE_URL_FIELD)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|url| is_https(url))
        .map(str::to_owned)
        .ok_or(BillingError::of(wire::RECHARGE_URL_UNCONFIGURED))
}

fn is_https(raw: &str) -> bool {
    url::Url::parse(raw)
        .is_ok_and(|url| url.scheme() == codes::HTTPS_SCHEME && url.host_str().is_some())
}

#[cfg(test)]
mod tests;
