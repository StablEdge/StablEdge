//! `forge` 域的 `SerializableError.code` 常量（单一来源）。
//!
//! 与前端 `src/platform/forgeErrorCodes.ts` 一一对齐，登记见 `docs/error-codes.md`
//! 「代码托管平台（forge）」一节。路径越权 / 非法复用 `git_status::codes`。

/// 当前仓库远端主机没有已连接的账号（或指定的账号键不存在 / 令牌缺失）。
pub const ACCOUNT_REQUIRED: &str = "FORGE_ACCOUNT_REQUIRED";

/// 令牌无效或已失效（平台返回 401，或添加账号时校验未通过）。
pub const TOKEN_INVALID: &str = "FORGE_TOKEN_INVALID";

/// 令牌权限不足（平台返回 403 且不是限流）。
pub const SCOPE_MISSING: &str = "FORGE_SCOPE_MISSING";

/// 平台或功能暂不支持（OAuth 未开放、平台不在首批范围）。
pub const NOT_SUPPORTED: &str = "FORGE_NOT_SUPPORTED";

/// `http://` 主机未经用户确认，或地址协议不受支持。
pub const INSECURE_HOST: &str = "FORGE_INSECURE_HOST";

/// 平台限流（重试后仍被限流，可稍后重试）。
pub const RATE_LIMITED: &str = "FORGE_RATE_LIMITED";

/// 同名仓库已存在。
pub const REPO_EXISTS: &str = "FORGE_REPO_EXISTS";

/// 平台接口返回非预期结果（含仓库不存在、响应无法解析）。
pub const API_FAILED: &str = "FORGE_API_FAILED";

/// 网络不可达、超时或连接中断（可重试）。
pub const NETWORK: &str = "FORGE_NETWORK";

/// Keyring 或账号索引文件读写失败。
pub const STORE_FAILED: &str = "FORGE_STORE_FAILED";

/// 入参不合法（主机、仓库名、命名空间、分支名、提交号）。
pub const INVALID_INPUT: &str = "FORGE_INVALID_INPUT";

/// 从 GitHub CLI 导入：本机找不到 `gh`。
pub const GH_NOT_INSTALLED: &str = "FORGE_GH_NOT_INSTALLED";

/// 从 GitHub CLI 导入：`gh` 没有登录这台服务器。
pub const GH_NOT_LOGGED_IN: &str = "FORGE_GH_NOT_LOGGED_IN";

/// 从 GitHub CLI 导入：`gh` 超时、版本过旧或异常退出。
pub const GH_FAILED: &str = "FORGE_GH_FAILED";

/// 从 GitHub CLI 导入：`gh` 给的是会被它自己轮换的短期令牌，副本很快失效，不导入。
pub const GH_TOKEN_EXPIRING: &str = "FORGE_GH_TOKEN_EXPIRING";

/// 从 GitLab CLI 导入：本机找不到 `glab`。
pub const GLAB_NOT_INSTALLED: &str = "FORGE_GLAB_NOT_INSTALLED";

/// 从 GitLab CLI 导入：`glab` 没有登录这台服务器。
pub const GLAB_NOT_LOGGED_IN: &str = "FORGE_GLAB_NOT_LOGGED_IN";

/// 从 GitLab CLI 导入：`glab` 超时、版本过旧或异常退出。
pub const GLAB_FAILED: &str = "FORGE_GLAB_FAILED";

/// 从 GitLab CLI 导入：`glab` 是用浏览器（OAuth）登录的，令牌由它定期更换，副本很快失效，不导入。
pub const GLAB_TOKEN_EXPIRING: &str = "FORGE_GLAB_TOKEN_EXPIRING";

/// 设备码登录：设备码过期（用户没在有效期内完成授权）。
pub const OAUTH_EXPIRED: &str = "FORGE_OAUTH_EXPIRED";

/// 设备码登录：用户在 GitHub 页面上拒绝了授权。
pub const OAUTH_DENIED: &str = "FORGE_OAUTH_DENIED";

/// 设备码登录：找不到这次登录（已取消、已被新的登录替换、已取走结果，或换了 StablEdge 账号）。
pub const OAUTH_FLOW_NOT_FOUND: &str = "FORGE_OAUTH_FLOW_NOT_FOUND";

/// 账号的登录已失效、宿主自己续不上：令牌已删除，需要重新连接。两种来源——设备码令牌过期且刷新失败；
/// 「跟随 GitHub CLI 登录」的账号，gh 退出了登录、换了账号或换成了短期令牌。
pub const REAUTH_REQUIRED: &str = "FORGE_REAUTH_REQUIRED";
