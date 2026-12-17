//! 本月额度 / 充值配置客户端（`billing_client`）的常量：对外错误码、UB 业务码、路径、租约有效期、
//! 额度字段名。错误码登记在 `docs/error-codes.md` §86。

/// 对外错误码（宿主核心码；终端桥原样转出，单测核对字面值一致）。
pub(crate) mod wire {
    /// 服务端拒绝（403）：没有这家企业的桌面权益，或企业上下文不可用（UB 4821）。
    pub(crate) const FORBIDDEN: &str = "BILLING_FORBIDDEN";
    /// 服务端暂不可用（5xx、UB 4822、连不上、宿主还没就绪）。
    pub(crate) const UNAVAILABLE: &str = "BILLING_UNAVAILABLE";
    /// 当前是个人上下文，这个接口要企业上下文（401 + `ENTERPRISE_CONTEXT_REQUIRED`）。不续期、不登出。
    pub(crate) const ENTERPRISE_CONTEXT_REQUIRED: &str = "BILLING_ENTERPRISE_CONTEXT_REQUIRED";
    /// 登录已失效：没有登录会话、会话被撤销（含他处改密），或续期一次后仍被拒。
    pub(crate) const AUTH_REQUIRED: &str = "BILLING_AUTH_REQUIRED";
    /// 充值配置里没有 https 的 `web_recharge_url`（UB 0.4.6 起下发）。
    pub(crate) const RECHARGE_URL_UNCONFIGURED: &str = "BILLING_RECHARGE_URL_UNCONFIGURED";
    /// 其他失败（应答形状不对、未知业务码）。
    pub(crate) const FAILED: &str = "BILLING_FAILED";
}

/// UB 桌面权益的业务码（`management/desktop_entitlement/exceptions.py`）。
pub(super) mod ub {
    /// 企业上下文不可用（HTTP 403）。
    pub(crate) const CONTEXT_UNAVAILABLE: i64 = 4821;
    /// 模型访问策略暂不可用（HTTP 503）。
    pub(crate) const MODEL_ACCESS_UNAVAILABLE: i64 = 4822;
}

pub(super) const HTTP_UNAUTHORIZED: u16 = 401;
pub(super) const HTTP_FORBIDDEN: u16 = 403;
/// 5xx 区间（含 503）。
pub(super) const HTTP_SERVER_ERRORS: std::ops::Range<u16> = 500..600;

/// 401 里「缺企业上下文」的标签（`data.error` / `detail.error`）。UB 尚未下发，先按它判。
pub(super) const ENTERPRISE_CONTEXT_TAG: &str = "ENTERPRISE_CONTEXT_REQUIRED";
/// 过渡兜底（2026-11-30 加；UB 下发上面的标签后删掉）：按 `message`（或字符串形态的 `detail`）
/// 原文认「缺企业上下文」，不分大小写。只比对，不展示。
pub(super) const ENTERPRISE_CONTEXT_MESSAGE: &str = "enterprise context required";

/// UB REST 前缀，接在 `lease.backend_url` 后面。
pub(super) const API_SUFFIX: &str = "/api/v1";
/// 本月权益与额度（企业 token）。
pub(super) const ENTITLEMENT_PATH: &str = "/desktop-entitlement";
/// 个人充值配置（user-first token，同图形版 `personalPayment.ts`）。
pub(super) const RECHARGE_CONFIG_PATH: &str = "/payment?owner_type=user&view=recharge_config";
/// 充值配置里的网页端充值页；宿主只校验是 https，不改写、不拼参数。
pub(super) const WEB_RECHARGE_URL_FIELD: &str = "web_recharge_url";
pub(super) const HTTPS_SCHEME: &str = "https";
/// 经 DAB 转出的错误放在 `detail` 里；过渡兜底要读它的字符串形态。
pub(super) const DETAIL_FIELD: &str = "detail";

/// 平时取租约的最小剩余有效期（秒）。
pub(super) const LEASE_TTL_SECS: i64 = 60;
/// 401 后续期要的有效期（秒，broker 的上限）。
pub(super) const LEASE_RENEW_TTL_SECS: i64 = 600;
/// 宿主还没就绪时租约失败的说明（只进日志）。
pub(super) const HOST_NOT_READY: &str = "host state not ready";

/// 额度快照字段（权益应答 `data.quota` 与 DAB `done.quota` 同形）。
pub(crate) mod quota {
    pub(crate) const QUOTA: &str = "quota";
    pub(crate) const YYYYMM: &str = "yyyymm";
    pub(crate) const BUDGET: &str = "budget";
    pub(crate) const USED: &str = "used";
    pub(crate) const REMAINING: &str = "remaining";
    pub(crate) const UNLIMITED: &str = "unlimited";
    pub(crate) const SOURCE: &str = "source";
    pub(crate) const BY_MODEL: &str = "by_model";
    pub(crate) const MODEL_KEY: &str = "model_key";
    pub(crate) const MODEL_NAME: &str = "model_name";
    pub(crate) const AMOUNT: &str = "amount";
    pub(crate) const TOTAL_TOKENS: &str = "total_tokens";
}
