//! 设备码登录与令牌刷新的字面量（单一来源）。
//!
//! 只内置公开的 client_id，不内置也不发送 client secret：GitHub 文档写明设备码得到的令牌
//! 刷新时 client_secret「Required unless the user access token was generated using the device flow」。

use std::time::Duration;

/// StablEdge 组织的 GitHub OAuth App（已开 Device Flow 与「Expire user access tokens」）。公开值，不是凭据。
pub const GITHUB_DEVICE_CLIENT_ID: &str = "Ov23liPhbGw8kREsGMw2";
/// gitlab.com 的 Application 暂未注册（0.4.5 只做预填 PAT 链接）：留空时设备码返回 `FORGE_NOT_SUPPORTED`。
pub const GITLAB_DEVICE_CLIENT_ID: &str = "";

/// GitHub OAuth 端点（github.com；GitHub Enterprise Server 不在本 App 范围内）。
pub const GITHUB_OAUTH_BASE: &str = "https://github.com";
pub const DEVICE_CODE_PATH: &str = "/login/device/code";
pub const TOKEN_PATH: &str = "/login/oauth/access_token";

/// 申请的权限：与 PAT 校验常量 `GITHUB_REQUIRED_SCOPES` 的权限名一致（`repo`、`read:org`），空格分隔。
pub const GITHUB_DEVICE_SCOPE: &str = "repo read:org";

/// 表单字段与取值。
pub const FIELD_CLIENT_ID: &str = "client_id";
pub const FIELD_SCOPE: &str = "scope";
pub const FIELD_DEVICE_CODE: &str = "device_code";
pub const FIELD_GRANT_TYPE: &str = "grant_type";
pub const FIELD_REFRESH_TOKEN: &str = "refresh_token";
pub const GRANT_DEVICE_CODE: &str = "urn:ietf:params:oauth:grant-type:device_code";
pub const GRANT_REFRESH_TOKEN: &str = "refresh_token";
pub const ACCEPT_JSON: &str = "application/json";

/// 平台在 HTTP 200 的 `error` 字段里返回的状态。
pub const ERR_AUTHORIZATION_PENDING: &str = "authorization_pending";
pub const ERR_SLOW_DOWN: &str = "slow_down";
pub const ERR_EXPIRED_TOKEN: &str = "expired_token";
pub const ERR_ACCESS_DENIED: &str = "access_denied";
pub const ERR_DEVICE_FLOW_DISABLED: &str = "device_flow_disabled";
/// 刷新令牌无效 / 已过期 / 已用过。
pub const ERR_BAD_REFRESH_TOKEN: &str = "bad_refresh_token";
pub const ERR_INVALID_GRANT: &str = "invalid_grant";

/// 轮询间隔下限、`slow_down` 时的加量、平台不给有效期时的默认值（秒）。
pub const MIN_INTERVAL_SECS: u64 = 5;
pub const SLOW_DOWN_STEP_SECS: u64 = 5;
pub const DEFAULT_EXPIRES_IN_SECS: u64 = 900;
/// 轮询里的「一秒」：测试下缩成 1 毫秒，断言间隔的秒数而不真的等待。
pub const SECOND: Duration = if cfg!(test) {
    Duration::from_millis(1)
} else {
    Duration::from_secs(1)
};

/// 单次 OAuth 请求超时。
pub const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);
pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

/// access token 距过期不足这么多秒就先刷新。
pub const REFRESH_LEAD_SECS: i64 = 300;
