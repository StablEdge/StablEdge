//! 平台无关的 API 入口：按 [`ForgePlatform`] 分派到 `github` / `gitlab` / `gitee`。
//!
//! 也负责 API 基址推导、入参校验和「创建仓库遇到冲突时确认是否同名已存在」。

use serde_json::Value;

use super::client::{AuthStyle, ForgeClient};
use super::codes;
use super::constants as c;
use super::types::{ForgeError, ForgePlatform, ForgeResult};
use super::{gitee, github, gitlab};

mod platform;
pub use platform::*;

/// 当前用户与令牌权限范围。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UserIdentity {
    pub login: String,
    /// `None`：平台不提供（GitHub fine-grained token、Gitee）。
    pub scopes: Option<Vec<String>>,
}

/// 绑定到单个账号的平台 API。
#[derive(Debug)]
pub struct ForgeApi {
    pub platform: ForgePlatform,
    pub client: ForgeClient,
}

impl ForgeApi {
    pub fn connect(
        platform: ForgePlatform,
        host: &str,
        token: String,
        allow_insecure_http: bool,
    ) -> ForgeResult<Self> {
        let base = api_base(platform, host, allow_insecure_http);
        let auth = match platform {
            ForgePlatform::Github => AuthStyle::Bearer,
            ForgePlatform::Gitlab => AuthStyle::PrivateToken,
            ForgePlatform::Gitee => AuthStyle::QueryParam,
        };
        let client = ForgeClient::new(&base, auth, token, allow_insecure_http)?;
        Ok(Self { platform, client })
    }

    pub async fn current_user(&self) -> ForgeResult<UserIdentity> {
        match self.platform {
            ForgePlatform::Github => github::current_user(&self.client).await,
            ForgePlatform::Gitlab => gitlab::current_user(&self.client).await,
            ForgePlatform::Gitee => gitee::current_user(&self.client).await,
        }
    }
}

/// API 基址：github.com / gitee.com 走公共 API；其余主机按自建实例拼路径。
pub fn api_base(platform: ForgePlatform, host: &str, allow_insecure_http: bool) -> String {
    let scheme = if allow_insecure_http {
        c::SCHEME_HTTP
    } else {
        c::SCHEME_HTTPS
    };
    match platform {
        ForgePlatform::Github if host == c::GITHUB_PUBLIC_HOST => c::GITHUB_PUBLIC_API.into(),
        ForgePlatform::Gitee if host == c::GITEE_PUBLIC_HOST => c::GITEE_PUBLIC_API.into(),
        ForgePlatform::Github => self_hosted(scheme, host, c::GITHUB_ENTERPRISE_API_PATH),
        ForgePlatform::Gitlab => self_hosted(scheme, host, c::GITLAB_API_PATH),
        ForgePlatform::Gitee => self_hosted(scheme, host, c::GITEE_API_PATH),
    }
}

fn self_hosted(scheme: &str, host: &str, path: &str) -> String {
    format!("{scheme}{}{host}{path}", c::SCHEME_SEPARATOR)
}

fn invalid(message: &str) -> ForgeError {
    ForgeError::new(codes::INVALID_INPUT, message.into())
}

fn is_name_char(ch: char, extra: &[char]) -> bool {
    ch.is_ascii_alphanumeric() || extra.contains(&ch)
}

pub fn validate_repo_path(path: &str) -> ForgeResult<()> {
    validate_path_like(path)?;
    path.contains(c::PATH_SEPARATOR)
        .then_some(())
        .ok_or_else(|| invalid("仓库路径不合法"))
}

fn validate_path_like(path: &str) -> ForgeResult<()> {
    let segments_ok = path.split(c::PATH_SEPARATOR).all(|seg| {
        !seg.is_empty()
            && seg != c::CURRENT_SEGMENT
            && seg != c::PARENT_SEGMENT
            && !seg.starts_with(c::OPTION_PREFIX)
    });
    let chars_ok = path
        .chars()
        .all(|ch| is_name_char(ch, c::NAMESPACE_EXTRA_CHARS));
    (segments_ok && chars_ok)
        .then_some(())
        .ok_or_else(|| invalid("仓库路径不合法"))
}

/// 分支名：拒绝空值、以 `-` 开头、空白 / 控制字符与 `..`（其余交给平台判断）。
pub fn validate_branch(branch: &str) -> ForgeResult<()> {
    let ok = !branch.is_empty()
        && !branch.starts_with(c::OPTION_PREFIX)
        && !branch.contains(c::PARENT_SEGMENT)
        && !branch
            .chars()
            .any(|ch| ch.is_whitespace() || ch.is_control());
    ok.then_some(()).ok_or_else(|| invalid("分支名不合法"))
}

pub fn validate_commit(commit: &str) -> ForgeResult<()> {
    let ok = (c::COMMIT_MIN_LEN..=c::COMMIT_MAX_LEN).contains(&commit.len())
        && commit.chars().all(|ch| ch.is_ascii_hexdigit());
    ok.then_some(()).ok_or_else(|| invalid("提交号不合法"))
}

/// 读取必需的字符串字段；缺失视为平台响应异常。
pub fn str_field(body: &Value, key: &str) -> ForgeResult<String> {
    body.get(key)
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| ForgeError::new(codes::API_FAILED, format!("平台响应缺少字段 {key}")))
}

pub fn opt_str(body: &Value, key: &str) -> Option<String> {
    body.get(key)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

pub fn u64_field(body: &Value, key: &str) -> ForgeResult<u64> {
    body.get(key)
        .and_then(Value::as_u64)
        .ok_or_else(|| ForgeError::new(codes::API_FAILED, format!("平台响应缺少字段 {key}")))
}

/// 列表响应（非数组视为空）。
pub fn array(body: &Value) -> &[Value] {
    body.as_array().map(Vec::as_slice).unwrap_or_default()
}
