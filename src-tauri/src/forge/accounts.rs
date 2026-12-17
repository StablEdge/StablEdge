//! 账号登记：主机校验、令牌校验（调平台「当前用户」）、权限范围检查、按远端主机选账号。
//!
//! 令牌只在本模块与 [`super::store`] 之间流转，绝不进入返回值或错误消息。

use super::api::{ForgeApi, UserIdentity};
use super::client::{mask_token, AuthStyle, ForgeClient};
use super::codes;
use super::constants as c;
use super::store::AccountStore;
use super::types::{ForgeAccountInfo, ForgeAccountOrigin, ForgeError, ForgePlatform, ForgeResult};
use crate::git_status::forge::GitProvider;

/// 添加账号的入参。
pub struct AccountAddInput<'a> {
    pub platform: ForgePlatform,
    pub host: &'a str,
    pub token: &'a str,
    pub allow_insecure_http: bool,
}

/// 把用户输入的主机规范化为 `host[:port]`（小写，无协议、路径与凭据）。
///
/// 输入带 `http://` 而未确认明文访问时返回 `FORGE_INSECURE_HOST`。
pub fn normalize_host(raw: &str, allow_insecure_http: bool) -> ForgeResult<String> {
    let raw = raw.trim();
    let with_scheme = if raw.contains(c::SCHEME_SEPARATOR) {
        raw.to_string()
    } else {
        format!("{}{}{raw}", c::SCHEME_HTTPS, c::SCHEME_SEPARATOR)
    };
    let invalid = || ForgeError::new(codes::INVALID_INPUT, "主机地址不合法".into());
    let parsed = url::Url::parse(&with_scheme).map_err(|_| invalid())?;
    super::client::ensure_scheme_allowed(parsed.scheme(), allow_insecure_http)?;
    let path_ok = parsed.path().is_empty() || parsed.path() == c::ROOT_PATH;
    if !parsed.username().is_empty()
        || parsed.password().is_some()
        || !path_ok
        || parsed.query().is_some()
    {
        return Err(invalid());
    }
    let host = parsed
        .host_str()
        .filter(|h| !h.is_empty())
        .ok_or_else(invalid)?;
    let host = host.to_ascii_lowercase();
    Ok(match parsed.port() {
        Some(port) => format!("{host}{}{port}", c::PORT_SEPARATOR),
        None => host,
    })
}

pub fn account_key(platform: ForgePlatform, host: &str, login: &str) -> String {
    [platform.as_str(), host, login].join(c::ACCOUNT_KEY_SEPARATOR)
}

/// 已知权限范围时列出缺失的关键权限；未知时不判断。
pub fn missing_scopes(platform: ForgePlatform, scopes: Option<&[String]>) -> Vec<String> {
    let Some(scopes) = scopes else {
        return Vec::new();
    };
    let required = match platform {
        ForgePlatform::Github => c::GITHUB_REQUIRED_SCOPES,
        ForgePlatform::Gitlab => c::GITLAB_REQUIRED_SCOPES,
        ForgePlatform::Gitee => &[],
    };
    required
        .iter()
        .filter(|(_, satisfied_by)| !scopes.iter().any(|s| satisfied_by.contains(&s.as_str())))
        .map(|(name, _)| (*name).to_string())
        .collect()
}

/// 构造账号对应的 API 客户端（测试可经 `store.api_base_override` 注入基址）。
pub fn connect(
    store: &AccountStore,
    platform: ForgePlatform,
    host: &str,
    token: String,
    allow_insecure_http: bool,
) -> ForgeResult<ForgeApi> {
    match &store.api_base_override {
        None => ForgeApi::connect(platform, host, token, allow_insecure_http),
        Some(base) => {
            let auth = match platform {
                ForgePlatform::Github => AuthStyle::Bearer,
                ForgePlatform::Gitlab => AuthStyle::PrivateToken,
                ForgePlatform::Gitee => AuthStyle::QueryParam,
            };
            let client = ForgeClient::new(base, auth, token, allow_insecure_http)?;
            Ok(ForgeApi { platform, client })
        }
    }
}

/// 校验令牌并登记账号（手填令牌）。校验规则见 [`verify_account`]。
pub async fn add_account(
    store: &AccountStore,
    input: AccountAddInput<'_>,
) -> ForgeResult<ForgeAccountInfo> {
    let account = verify_account(store, &input, ForgeAccountOrigin::Manual).await?;
    store.save(account.clone(), clean_token(input.token)?)?;
    Ok(account)
}

/// 去掉首尾空白并检查令牌格式（非空、不超长、不含空白）。
pub fn clean_token(raw: &str) -> ForgeResult<&str> {
    let token = raw.trim();
    if token.is_empty() || token.len() > c::TOKEN_MAX_LEN || token.chars().any(char::is_whitespace)
    {
        return Err(ForgeError::new(
            codes::TOKEN_INVALID,
            "令牌格式不正确".into(),
        ));
    }
    Ok(token)
}

/// 只校验、不写存储：调平台「当前用户」拿身份与权限范围，返回待登记的账号。
/// 导入 / 设备码命令先联网校验，再在账号写锁下保存（写锁不能跨网络 IO 持有）。
///
/// 校验失败（含 403 / 账号无法读取）统一为 `FORGE_TOKEN_INVALID`；网络与限流错误原样返回（可重试）。
pub async fn verify_account(
    store: &AccountStore,
    input: &AccountAddInput<'_>,
    origin: ForgeAccountOrigin,
) -> ForgeResult<ForgeAccountInfo> {
    let host = normalize_host(input.host, input.allow_insecure_http)?;
    let token = clean_token(input.token)?;
    let api = connect(
        store,
        input.platform,
        &host,
        token.to_string(),
        input.allow_insecure_http,
    )?;
    let UserIdentity { login, scopes } = api.current_user().await.map_err(|e| {
        if e.retryable || e.code == codes::INSECURE_HOST {
            e
        } else {
            ForgeError::new(
                codes::TOKEN_INVALID,
                "令牌校验未通过：无效、已过期或无权读取账号".into(),
            )
        }
    })?;
    let missing = missing_scopes(input.platform, scopes.as_deref());
    let account = ForgeAccountInfo {
        key: account_key(input.platform, &host, &login),
        platform: input.platform,
        host,
        login,
        scopes,
        missing_scopes: missing,
        allow_insecure_http: input.allow_insecure_http,
        token_mask: mask_token(token),
        added_at: chrono::Utc::now().to_rfc3339(),
        origin,
        reauth_required: false,
        cli_check_issue: None,
    };
    Ok(account)
}

/// 远端识别出的平台 → 本模块平台（其余平台不开放 API）。
pub fn platform_of(provider: GitProvider) -> Option<ForgePlatform> {
    match provider {
        GitProvider::Github => Some(ForgePlatform::Github),
        GitProvider::Gitlab => Some(ForgePlatform::Gitlab),
        GitProvider::Gitee => Some(ForgePlatform::Gitee),
        _ => None,
    }
}

/// 账号主机（去掉端口、SSH 专用前缀）是否与远端主机一致。
fn host_matches(account_host: &str, remote_host: &str) -> bool {
    let strip = |h: &str| {
        let h = h.to_ascii_lowercase();
        let h = h
            .split(c::PORT_SEPARATOR)
            .next()
            .unwrap_or_default()
            .to_string();
        match h.strip_prefix(c::SSH_HOST_PREFIX) {
            Some(rest) if rest.contains('.') => rest.to_string(),
            _ => h,
        }
    };
    strip(account_host) == strip(remote_host)
}

/// 与远端同主机（平台可识别时还要同平台）的全部账号，按登记顺序。
pub fn candidates<'a>(
    accounts: &'a [ForgeAccountInfo],
    platform: Option<ForgePlatform>,
    remote_host: &str,
) -> Vec<&'a ForgeAccountInfo> {
    accounts
        .iter()
        .filter(|a| platform.is_none_or(|p| a.platform == p) && host_matches(&a.host, remote_host))
        .collect()
}

/// 选账号：只在与远端同主机（平台可识别时还要同平台）的账号里选；`preferred`
/// 指定时必须命中其中之一。不跨主机回退，保证个人账号与公司账号互不串用。
///
/// `platform = None`：远端主机名看不出平台（如 `git.corp.com` 上的自建 GitLab），
/// 以用户添加账号时选的平台为准。
pub fn select_account(
    accounts: &[ForgeAccountInfo],
    platform: Option<ForgePlatform>,
    remote_host: &str,
    preferred: Option<&str>,
) -> ForgeResult<ForgeAccountInfo> {
    let mut candidates = candidates(accounts, platform, remote_host).into_iter();
    let found = match preferred {
        Some(key) => candidates.find(|a| a.key == key),
        None => candidates.next(),
    };
    found.cloned().ok_or_else(|| {
        ForgeError::new(
            codes::ACCOUNT_REQUIRED,
            format!("还没有连接 {remote_host} 的账号"),
        )
    })
}

/// 用账号的令牌构造 API（只有测试用；生产路径各自取令牌后走 [`connect`]）。
#[cfg(test)]
pub fn api_for(store: &AccountStore, account: &ForgeAccountInfo) -> ForgeResult<ForgeApi> {
    let token = store.token(&account.key)?;
    connect(
        store,
        account.platform,
        &account.host,
        token,
        account.allow_insecure_http,
    )
}
