//! 邀请码加入企业（S5）：查邀请、用邀请码加入，终端桥和图形版的「输入邀请码」入口共用这一份。
//!
//! 契约（UB e6ac358，`ops-tmp/linux-tui/UB答终端16问-11-30.md`）：
//! - `GET {base}/invite/{码}`：不要鉴权，回邀请的公开信息；这里只放行白名单字段（[`LOOKUP_FIELDS`]），
//!   受邀人、邀请人、留言一律不转出去；
//! - `POST {base}/invite/{码}/login-join`：请求体 `{}`，user-first token；直接加入回
//!   `{joined: true, company_uuid, …}`，要审批回 `{approval_submitted: true, approval_uuid, …}`。
//!   桌面端不带 `client_type`。
//!
//! 业务码 → 本模块的错误码见 [`classify`]；错误码登记在 `docs/error-codes.md` §87。

use reqwest::Method;
use serde_json::{json, Map, Value};

use super::userbackend::{OpContext, OpError, UbReply, UserBackendClient};

/// 错误码（§87）。值只增不改：终端客户端与图形版前端按它分流。
pub mod codes {
    /// 邀请码不对、不存在、已撤销或已用完（UB 4803 / 404、4805、4813），或输入里取不出码。
    pub const INVITE_INVALID: &str = "AUTH_JOIN_INVITE_INVALID";
    /// 邀请已过期或企业暂不接受加入（UB 4806）。
    pub const INVITE_UNAVAILABLE: &str = "AUTH_JOIN_INVITE_UNAVAILABLE";
    /// 企业席位已满（UB 4804，只在加入接口上这样认：别的接口复用了 4804）。
    pub const SEATS_EXCEEDED: &str = "AUTH_JOIN_SEATS_EXCEEDED";
    /// 登录已失效（UB 4807 / 401）：要重新登录再加入。
    pub const AUTH_REQUIRED: &str = "AUTH_JOIN_AUTH_REQUIRED";
    /// 账号未激活，不能用邀请码加入（UB 4815 / 403 `INVITE_ACCOUNT_INACTIVE`，UB 0.4.6 上线）。
    pub const ACCOUNT_INACTIVE: &str = "AUTH_JOIN_ACCOUNT_INACTIVE";
    /// 连不上服务器。可以稍后再试。
    pub const NETWORK: &str = "AUTH_JOIN_NETWORK";
    /// 其他失败（服务端出错、应答形状不对）。
    pub const FAILED: &str = "AUTH_JOIN_FAILED";
}

/// UB 业务码（只列本模块分流要用的）。
mod ub {
    pub const INVITE_NOT_FOUND: i64 = 4803;
    pub const SEATS_EXCEEDED: i64 = 4804;
    pub const INVITE_REVOKED: i64 = 4805;
    pub const INVITE_UNAVAILABLE: i64 = 4806;
    pub const AUTH_REQUIRED: i64 = 4807;
    pub const INVITE_EXHAUSTED: i64 = 4813;
    pub const ACCOUNT_INACTIVE: i64 = 4815;
    pub const ALREADY_MEMBER: i64 = 4105;
    pub const PENDING_APPROVAL: i64 = 4904;
    /// `data.error` 里的账号未激活标签（业务码缺失时兜底）。
    pub const ACCOUNT_INACTIVE_TAG: &str = "INVITE_ACCOUNT_INACTIVE";
    pub const HTTP_UNAUTHORIZED: u16 = 401;
    pub const HTTP_NOT_FOUND: u16 = 404;
}

/// 查邀请应答里放行给客户端的字段（白名单）。
pub const LOOKUP_FIELDS: [&str; 8] = [
    "company_name",
    "short_name",
    "logo_url",
    "department_name",
    "role",
    "require_approval",
    "expires_at",
    "invite_kind",
];

/// 邀请链接里放码的查询参数（先找 `invite_code`，再找 `token`）。
const CODE_QUERY_KEYS: [&str; 2] = ["invite_code", "token"];
/// 当成链接解析的协议。
const LINK_SCHEMES: [&str; 2] = ["https", "http"];
const INVITE_PATH: &str = "/invite/";
const JOIN_SUFFIX: &str = "/login-join";
const JOINED_FIELD: &str = "joined";
const APPROVAL_FIELD: &str = "approval_submitted";
const COMPANY_UUID_FIELD: &str = "company_uuid";

/// 加入的结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum JoinOutcome {
    /// 已经加入（`company_uuid` 可能为空：服务端没带）。
    Joined { company_uuid: String },
    /// 本来就是这家企业的成员（UB 4105）：当成加入成功，重拉企业列表。
    AlreadyMember,
    /// 已提交，等管理员审批（直接回的审批单，或 UB 4904 已有待审批的申请）。
    PendingApproval,
}

impl JoinOutcome {
    /// 线上取值：`joined` / `already_member` / `pending_approval`。
    pub fn status(&self) -> &'static str {
        match self {
            Self::Joined { .. } => "joined",
            Self::AlreadyMember => "already_member",
            Self::PendingApproval => "pending_approval",
        }
    }
}

/// 失败：只有错误码（[`codes`]），不带服务端原话（原话可能带受邀人信息）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct JoinError {
    pub code: &'static str,
}

impl JoinError {
    fn of(code: &'static str) -> Self {
        Self { code }
    }

    /// 可以原样再试（网络层失败）。
    pub fn retryable(&self) -> bool {
        self.code == codes::NETWORK
    }
}

/// 用户粘进来的东西 → 邀请码：去首尾空白；是 `http(s)` 链接时取查询参数 `invite_code` 或 `token`
/// （不看 `#` 后面），否则整串就是码。取不出来为 `None`。
pub fn parse_invite_input(raw: &str) -> Option<String> {
    let text = raw.trim();
    let code = match reqwest::Url::parse(text) {
        Ok(url) if LINK_SCHEMES.contains(&url.scheme()) => CODE_QUERY_KEYS
            .iter()
            .find_map(|key| {
                url.query_pairs()
                    .find(|(name, _)| name == key)
                    .map(|(_, value)| value.trim().to_owned())
            })
            .unwrap_or_default(),
        _ => text.to_owned(),
    };
    (!code.is_empty()).then_some(code)
}

/// 码放进路径段：除 RFC 3986 的非保留字符外一律百分号编码（`/`、`%`、空格都编码）。
pub fn encode_segment(code: &str) -> String {
    let mut out = String::with_capacity(code.len());
    for byte in code.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~') {
            out.push(char::from(byte));
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// 只留白名单字段（形状不对回空对象）。
pub fn whitelist(data: &Value) -> Value {
    let mut out = Map::new();
    for field in LOOKUP_FIELDS {
        if let Some(value) = data.get(field).filter(|value| !value.is_null()) {
            out.insert(field.to_owned(), value.clone());
        }
    }
    Value::Object(out)
}

/// 哪个接口的应答（4804 只在加入接口上认成席位已满）。
#[derive(Clone, Copy, PartialEq, Eq)]
enum Stage {
    Lookup,
    Join,
}

/// 失败的应答 → 加入的结果（4105 / 4904 不算失败）或错误码。
fn classify(reply: &UbReply, stage: Stage) -> Result<JoinOutcome, JoinError> {
    let code = reply.code();
    if reply.error_tag() == Some(ub::ACCOUNT_INACTIVE_TAG) {
        return Err(JoinError::of(codes::ACCOUNT_INACTIVE));
    }
    let error = match code {
        Some(ub::ALREADY_MEMBER) if stage == Stage::Join => return Ok(JoinOutcome::AlreadyMember),
        Some(ub::PENDING_APPROVAL) if stage == Stage::Join => {
            return Ok(JoinOutcome::PendingApproval)
        }
        Some(ub::INVITE_NOT_FOUND | ub::INVITE_REVOKED | ub::INVITE_EXHAUSTED) => {
            codes::INVITE_INVALID
        }
        Some(ub::INVITE_UNAVAILABLE) => codes::INVITE_UNAVAILABLE,
        Some(ub::SEATS_EXCEEDED) if stage == Stage::Join => codes::SEATS_EXCEEDED,
        Some(ub::AUTH_REQUIRED) => codes::AUTH_REQUIRED,
        Some(ub::ACCOUNT_INACTIVE) => codes::ACCOUNT_INACTIVE,
        _ if reply.http_status == ub::HTTP_NOT_FOUND => codes::INVITE_INVALID,
        _ if reply.http_status == ub::HTTP_UNAUTHORIZED => codes::AUTH_REQUIRED,
        _ => codes::FAILED,
    };
    Err(JoinError::of(error))
}

fn network_or_failed(error: OpError) -> JoinError {
    JoinError::of(if error.is_network() {
        codes::NETWORK
    } else {
        codes::FAILED
    })
}

/// 加入接口成功应答的 `data` → 结果。
fn joined_from(data: Option<&Value>) -> Result<JoinOutcome, JoinError> {
    let data = data.unwrap_or(&Value::Null);
    let flag = |field: &str| data.get(field).and_then(Value::as_bool) == Some(true);
    if flag(JOINED_FIELD) {
        let company_uuid = data
            .get(COMPANY_UUID_FIELD)
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        return Ok(JoinOutcome::Joined { company_uuid });
    }
    if flag(APPROVAL_FIELD) {
        return Ok(JoinOutcome::PendingApproval);
    }
    Err(JoinError::of(codes::FAILED))
}

/// 查邀请（不要鉴权）：`raw` 是用户的原始输入（码或邀请链接）→ 白名单字段。
pub async fn lookup(
    client: &UserBackendClient,
    ctx: &OpContext,
    raw: &str,
) -> Result<Value, JoinError> {
    let code = parse_invite_input(raw).ok_or_else(|| JoinError::of(codes::INVITE_INVALID))?;
    let path = format!("{INVITE_PATH}{}", encode_segment(&code));
    let reply = client
        .send(Method::GET, &path, None, None, ctx)
        .await
        .map_err(network_or_failed)?;
    if !reply.succeeded() {
        // 查邀请没有「已是成员」「待审批」这两种结果，`classify` 在 Lookup 阶段只回错误。
        let failed = JoinError::of(codes::FAILED);
        return Err(classify(&reply, Stage::Lookup).err().unwrap_or(failed));
    }
    Ok(whitelist(reply.data().unwrap_or(&Value::Null)))
}

/// 用邀请码加入（user-first token）。
pub async fn join(
    client: &UserBackendClient,
    ctx: &OpContext,
    user_access: &str,
    raw: &str,
) -> Result<JoinOutcome, JoinError> {
    let code = parse_invite_input(raw).ok_or_else(|| JoinError::of(codes::INVITE_INVALID))?;
    let path = format!("{INVITE_PATH}{}{JOIN_SUFFIX}", encode_segment(&code));
    let reply = client
        .send(
            Method::POST,
            &path,
            Some(user_access),
            Some(&json!({})),
            ctx,
        )
        .await
        .map_err(network_or_failed)?;
    if reply.succeeded() {
        joined_from(reply.data())
    } else {
        classify(&reply, Stage::Join)
    }
}

#[cfg(test)]
#[path = "userbackend_invite_tests.rs"]
mod tests;
