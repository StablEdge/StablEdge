/**
 * forge 域（代码托管平台账号 / 创建仓库 / MR / CI）错误码，由 `errorCodes.ts` 展开进 `ERROR_CODE`。
 * 与宿主 `src-tauri/src/forge/codes.rs` 一一对齐；调用方一律经 `ERROR_CODE.FORGE_*` 引用。
 * 登记见 `docs/error-codes.md`「代码托管平台（forge）」一节。路径越权 / 非法复用 `GIT_STATUS_*`。
 */
export const FORGE_ERROR = {
  /** 当前仓库远端主机没有已连接的账号（或指定账号不存在 / 令牌缺失）：引导去平台账号设置。 */
  FORGE_ACCOUNT_REQUIRED: "FORGE_ACCOUNT_REQUIRED",
  /** 令牌无效或已失效（平台返回 401，或添加账号时校验未通过）。 */
  FORGE_TOKEN_INVALID: "FORGE_TOKEN_INVALID",
  /** 令牌权限不足（平台返回 403 且不是限流）。 */
  FORGE_SCOPE_MISSING: "FORGE_SCOPE_MISSING",
  /** 平台或功能暂不支持（OAuth 未开放、平台不在首批范围）。 */
  FORGE_NOT_SUPPORTED: "FORGE_NOT_SUPPORTED",
  /** `http://` 主机未经用户确认，或地址协议不受支持。 */
  FORGE_INSECURE_HOST: "FORGE_INSECURE_HOST",
  /** 平台限流（重试后仍被限流，可稍后重试）。 */
  FORGE_RATE_LIMITED: "FORGE_RATE_LIMITED",
  /** 同名仓库已存在：可改名或选择「使用已有仓库」。 */
  FORGE_REPO_EXISTS: "FORGE_REPO_EXISTS",
  /** 平台接口返回非预期结果（含仓库不存在、响应无法解析）。 */
  FORGE_API_FAILED: "FORGE_API_FAILED",
  /** 网络不可达、超时或连接中断（可重试）。 */
  FORGE_NETWORK: "FORGE_NETWORK",
  /** Keyring 或账号索引文件读写失败。 */
  FORGE_STORE_FAILED: "FORGE_STORE_FAILED",
  /** 入参不合法（主机、仓库名、命名空间、分支名、提交号）。 */
  FORGE_INVALID_INPUT: "FORGE_INVALID_INPUT",
  /** 从 GitHub CLI 导入：本机找不到 `gh`。 */
  FORGE_GH_NOT_INSTALLED: "FORGE_GH_NOT_INSTALLED",
  /** 从 GitHub CLI 导入：`gh` 没有登录这台服务器。 */
  FORGE_GH_NOT_LOGGED_IN: "FORGE_GH_NOT_LOGGED_IN",
  /** 从 GitHub CLI 导入：`gh` 超时、版本过旧或异常退出。 */
  FORGE_GH_FAILED: "FORGE_GH_FAILED",
  /** 从 GitHub CLI 导入：gh 给的是会被它自己轮换的短期令牌，不导入；当场给退路（设备码登录或粘贴个人令牌）。 */
  FORGE_GH_TOKEN_EXPIRING: "FORGE_GH_TOKEN_EXPIRING",
  /** 从 GitLab CLI 导入：本机找不到 `glab`。 */
  FORGE_GLAB_NOT_INSTALLED: "FORGE_GLAB_NOT_INSTALLED",
  /** 从 GitLab CLI 导入：`glab` 没有登录这台服务器。 */
  FORGE_GLAB_NOT_LOGGED_IN: "FORGE_GLAB_NOT_LOGGED_IN",
  /** 从 GitLab CLI 导入：`glab` 超时、版本过旧或异常退出。 */
  FORGE_GLAB_FAILED: "FORGE_GLAB_FAILED",
  /** 从 GitLab CLI 导入：glab 是用浏览器登录的，令牌由它定期更换，不导入；当场引导改为粘贴个人令牌。 */
  FORGE_GLAB_TOKEN_EXPIRING: "FORGE_GLAB_TOKEN_EXPIRING",
  /** 设备码登录：设备码过期（没在有效期内完成授权）。 */
  FORGE_OAUTH_EXPIRED: "FORGE_OAUTH_EXPIRED",
  /** 设备码登录：用户在 GitHub 页面上拒绝了授权。 */
  FORGE_OAUTH_DENIED: "FORGE_OAUTH_DENIED",
  /** 设备码登录：这次登录已取消、被新的登录替换、结果已取走，或换了 StablEdge 账号。 */
  FORGE_OAUTH_FLOW_NOT_FOUND: "FORGE_OAUTH_FLOW_NOT_FOUND",
  /** 登录已失效、宿主自己续不上（设备码令牌刷新失败；跟随的 GitHub CLI 登录变了或没了）：令牌已删除，需要重新连接。 */
  FORGE_REAUTH_REQUIRED: "FORGE_REAUTH_REQUIRED",
} as const;
