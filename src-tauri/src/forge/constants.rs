//! `forge` 域字面量（单一来源，零魔法值）。
//!
//! 各平台的接口路径模板放在对应的 `github.rs` / `gitlab.rs` / `gitee.rs` 顶部，
//! 这里只放跨平台共用的协议、超时、重试、存储与校验常量。

use std::time::Duration;

/// 账号索引文件（`<user_root>/forge_accounts.json`）：只存非敏感元数据。
pub const ACCOUNTS_INDEX_FILE: &str = "forge_accounts.json";
/// 账号索引格式版本。
pub const ACCOUNTS_INDEX_VERSION: u32 = 1;
/// Keyring 条目名前缀：`forge|<用户作用域>|<账号键>`。
pub const KEYRING_ENTRY_PREFIX: &str = "forge";
/// Keyring 条目名分隔符。
pub const KEYRING_ENTRY_SEPARATOR: &str = "|";
/// 账号键分隔符：`<platform>/<host>/<login>`（主机与账号名都不含 `/`）。
pub const ACCOUNT_KEY_SEPARATOR: &str = "/";

pub const SCHEME_HTTPS: &str = "https";
pub const SCHEME_HTTP: &str = "http";
pub const SCHEME_SEPARATOR: &str = "://";
/// URL 根路径（主机输入不允许带路径）。
pub const ROOT_PATH: &str = "/";
/// 主机与端口分隔符。
pub const PORT_SEPARATOR: char = ':';

/// github.com 的 API 基址；其余主机按 GitHub Enterprise Server 处理。
pub const GITHUB_PUBLIC_HOST: &str = "github.com";
pub const GITHUB_PUBLIC_API: &str = "https://api.github.com";
pub const GITHUB_ENTERPRISE_API_PATH: &str = "/api/v3";
pub const GITLAB_API_PATH: &str = "/api/v4";
/// Gitee 公有云 API 基址；其它主机（私有部署）按 `<host>/api/v5` 处理。
pub const GITEE_PUBLIC_HOST: &str = "gitee.com";
pub const GITEE_PUBLIC_API: &str = "https://gitee.com/api/v5";
pub const GITEE_API_PATH: &str = "/api/v5";
/// SSH 专用主机名前缀（`ssh.github.com` → `github.com`）。
pub const SSH_HOST_PREFIX: &str = "ssh.";

/// 单次请求总超时与连接超时。
pub const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// 瞬时错误（限流 / GET 的网络失败）最多重试次数。
pub const MAX_RETRIES: u32 = 2;
/// 指数退避基数与上限（毫秒）；测试下缩短，避免拖慢用例。
pub const BACKOFF_BASE_MS: u64 = if cfg!(test) { 1 } else { 800 };
pub const BACKOFF_MAX_MS: u64 = if cfg!(test) { 5 } else { 8_000 };
/// 单个响应体上限：平台接口的 JSON 都远小于此值。
pub const MAX_RESPONSE_BYTES: usize = 4 * 1024 * 1024;
/// 错误消息里附带的平台说明最多字符数。
pub const ERROR_DETAIL_MAX_CHARS: usize = 200;

pub const USER_AGENT: &str = "StablEdge-Desktop";
/// 列表接口每页条数（只取第一页，足够覆盖命名空间与打开中的合并请求）。
pub const PAGE_SIZE: &str = "100";

/// 请求头 / 查询参数。
pub const HEADER_AUTHORIZATION: &str = "authorization";
pub const AUTH_BEARER_PREFIX: &str = "Bearer ";
pub const HEADER_GITLAB_TOKEN: &str = "private-token";
pub const GITEE_TOKEN_PARAM: &str = "access_token";
pub const HEADER_ACCEPT: &str = "accept";
pub const GITHUB_ACCEPT: &str = "application/vnd.github+json";
pub const HEADER_GITHUB_API_VERSION: &str = "x-github-api-version";
pub const GITHUB_API_VERSION: &str = "2022-11-28";
/// GitHub classic token 的权限范围响应头；fine-grained token 没有此头。
pub const HEADER_GITHUB_SCOPES: &str = "x-oauth-scopes";
pub const SCOPE_LIST_SEPARATOR: char = ',';

/// 限流判定：429，或 403 且剩余额度为 0 / 带 `Retry-After`。
pub const STATUS_RATE_LIMITED: u16 = 429;
pub const STATUS_UNAUTHORIZED: u16 = 401;
pub const STATUS_FORBIDDEN: u16 = 403;
pub const STATUS_BAD_REQUEST: u16 = 400;
pub const STATUS_UNPROCESSABLE: u16 = 422;
pub const STATUS_CONFLICT: u16 = 409;
pub const HEADER_RATE_REMAINING: &str = "x-ratelimit-remaining";
pub const HEADER_GITLAB_RATE_REMAINING: &str = "ratelimit-remaining";
pub const HEADER_RETRY_AFTER: &str = "retry-after";
pub const RATE_REMAINING_EXHAUSTED: &str = "0";
pub const MILLIS_PER_SECOND: u64 = 1_000;

/// 令牌掩码：只露出前几位（平台前缀，如 `ghp_`）。
pub const TOKEN_MASK_VISIBLE: usize = 4;
/// 短于此长度的令牌整体遮蔽。
pub const TOKEN_MASK_MIN_LEN: usize = 8;
pub const TOKEN_MASK_SUFFIX: &str = "****";
pub const TOKEN_MAX_LEN: usize = 1024;

/// 仓库名 / 命名空间 / 分支 / 提交号校验。
pub const REPO_NAME_MAX_LEN: usize = 100;
pub const REPO_NAME_EXTRA_CHARS: &[char] = &['.', '_', '-'];
pub const NAMESPACE_EXTRA_CHARS: &[char] = &['.', '_', '-', '/'];
pub const OPTION_PREFIX: &str = "-";
pub const PATH_SEPARATOR: char = '/';
pub const CURRENT_SEGMENT: &str = ".";
pub const PARENT_SEGMENT: &str = "..";
pub const COMMIT_MIN_LEN: usize = 4;
pub const COMMIT_MAX_LEN: usize = 64;
pub const GIT_SUFFIX: &str = ".git";

/// 各平台需要的最小权限：`(权限名, 可满足它的权限集合)`。缺失项只提示，不报错。
pub const GITHUB_REQUIRED_SCOPES: &[(&str, &[&str])] = &[
    ("repo", &["repo"]),
    ("read:org", &["read:org", "write:org", "admin:org"]),
];
pub const GITLAB_REQUIRED_SCOPES: &[(&str, &[&str])] = &[("api", &["api"])];

/// 日志 target。
pub const LOG_TARGET: &str = "forge";

/// 读本机命令行工具（gh / glab）的登录：单次子进程的超时。
pub const CLI_TIMEOUT: Duration = Duration::from_secs(10);
/// gh 与 glab 的参数解析报「不认识的参数」（版本过旧；比较前统一转小写）。
pub const CLI_UNKNOWN_FLAG_MARKER: &str = "unknown flag";

/// 从 GitHub CLI 导入（`gh auth token --hostname <主机> --no-refresh`）。
pub const GH_PROGRAM: &str = "gh";
pub const GH_AUTH: &str = "auth";
pub const GH_TOKEN_SUBCOMMAND: &str = "token";
pub const GH_HOSTNAME_FLAG: &str = "--hostname";
pub const GH_NO_REFRESH_FLAG: &str = "--no-refresh";
/// gh 优先回显这些环境变量，拿到的就不是 gh 的登录令牌：子进程里清掉。
/// 前两个对 github.com 生效，后两个对 GitHub Enterprise Server 生效。
pub const GH_CLEARED_ENV: &[&str] = &[
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "GH_ENTERPRISE_TOKEN",
    "GITHUB_ENTERPRISE_TOKEN",
];
/// 禁止交互提示与更新提示。
pub const GH_EXTRA_ENV: &[(&str, &str)] =
    &[("GH_PROMPT_DISABLED", "1"), ("GH_NO_UPDATE_NOTIFIER", "1")];
/// gh 的 stderr 判定（只用于分类，原文不外传；比较前统一转小写）。
pub const GH_NOT_LOGGED_IN_MARKERS: &[&str] = &["no oauth token", "not logged in", "gh auth login"];
/// 可刷新的短期令牌：gh 会在 stderr 提示它会过期或被轮换。
pub const GH_EXPIRING_MARKER: &str = "will expire";
/// GitHub App 用户令牌前缀（短期、由 gh 轮换）。
pub const GH_SHORT_LIVED_PREFIXES: &[&str] = &["ghu_"];
/// 「跟随 GitHub CLI 登录」的账号：同一个账号两次向 gh 核对之间至少隔这么久
/// （平台回 401 之后的那一次不受这个限制）。
pub const GH_REFERENCE_CHECK_INTERVAL: Duration = Duration::from_secs(60);
/// gh 跑不起来（没安装、超时、读取失败）时这类账号仍沿用上次读到的令牌。连续这么多次核对不了，
/// 或距上次核对成功超过 [`GH_CHECK_WARN_AFTER`]，就在账号上提示「无法核对 GitHub CLI 的登录状态」（Q-165）。
pub const GH_CHECK_WARN_FAILURES: u32 = 3;
pub const GH_CHECK_WARN_AFTER: Duration = Duration::from_secs(24 * 60 * 60);

/// 从 GitLab CLI 导入（`glab config get <键> --host <主机>`）。
pub const GLAB_PROGRAM: &str = "glab";
pub const GLAB_CONFIG: &str = "config";
pub const GLAB_GET: &str = "get";
pub const GLAB_HOST_FLAG: &str = "--host";
/// glab 配置里的键：令牌，以及「是不是用浏览器（OAuth）登录的」。
pub const GLAB_KEY_TOKEN: &str = "token";
pub const GLAB_KEY_IS_OAUTH2: &str = "is_oauth2";
/// `is_oauth2` 的值为它时是浏览器登录：令牌由 glab 定期更换，不导入。
pub const GLAB_OAUTH2_ENABLED: &str = "true";
/// glab 读配置时环境变量优先于它自己存的登录，拿到的就不是 glab 的登录：子进程里清掉。
/// 前三个顶替令牌，`GLAB_IS_OAUTH2` 顶替登录方式，后三个顶替主机；最后一个会让 glab 改用 CI 的凭据。
pub const GLAB_CLEARED_ENV: &[&str] = &[
    "GITLAB_TOKEN",
    "GITLAB_ACCESS_TOKEN",
    "OAUTH_TOKEN",
    "GLAB_IS_OAUTH2",
    "GITLAB_HOST",
    "GITLAB_URI",
    "GL_HOST",
    "GLAB_ENABLE_CI_AUTOLOGIN",
];
/// 禁止交互提示。
pub const GLAB_EXTRA_ENV: &[(&str, &str)] = &[("GLAB_NO_PROMPT", "1")];
