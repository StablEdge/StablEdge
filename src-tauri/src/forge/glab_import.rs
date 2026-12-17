//! 从 GitLab CLI 导入账号（Q-150 / Q-151）：只在用户点击「从 GitLab CLI 导入」时执行。
//!
//! - 只导用个人令牌登录的：先执行 `glab config get is_oauth2 --host <主机>`，是 `true` 就是用浏览器
//!   （OAuth）登录的，令牌由 glab 定期更换，存下来的副本很快失效——不读它的令牌，返回
//!   `FORGE_GLAB_TOKEN_EXPIRING`，界面当场引导改为粘贴个人令牌；
//! - 再执行 `glab config get token --host <主机>` 取令牌（存在系统钥匙串里的 glab 自己会取出来）；
//!   这个键没有值时 glab 什么都不打印，按「没有登录这台服务器」处理；
//! - 子进程清掉会顶替 glab 自己登录的环境变量（[`c::GLAB_CLEARED_ENV`]）：glab 读配置时环境变量优先；
//! - 拿到的令牌交给 [`super::accounts::verify_account`] 校验身份与权限范围，再在 Keyring 另存一份副本，
//!   之后不再依赖 glab；
//! - 令牌和 glab 的 stderr 原文都不进日志、错误消息与返回值；日志只记阶段与错误码。
//!
//! 判据来自 glab 的源码（`internal/commands/config/get`、`internal/config`）。

use super::cli::{self, CliHost, CliOutput, CliRunError};
use super::codes;
use super::constants as c;
use super::types::{ForgeError, ForgeResult};

/// 读 glab 配置里一个键的参数。
fn get_args<'a>(key: &'a str, host: &'a CliHost) -> Vec<&'a str> {
    vec![
        c::GLAB_CONFIG,
        c::GLAB_GET,
        key,
        c::GLAB_HOST_FLAG,
        host.as_str(),
    ]
}

/// 读「是不是用浏览器登录的」的参数。
pub fn oauth_args(host: &CliHost) -> Vec<&str> {
    get_args(c::GLAB_KEY_IS_OAUTH2, host)
}

/// 读令牌的参数。
pub fn token_args(host: &CliHost) -> Vec<&str> {
    get_args(c::GLAB_KEY_TOKEN, host)
}

/// 运行一次 glab（`args` 为固定白名单参数加主机）。
pub async fn run_glab(args: &[&str]) -> Result<CliOutput, CliRunError> {
    cli::run(
        c::GLAB_PROGRAM,
        args,
        c::GLAB_CLEARED_ENV,
        c::GLAB_EXTRA_ENV,
    )
    .await
}

/// 从 glab 的输出取这个键的值（没有值时是空串）；失败映射为明确的错误码（消息不含 stderr 原文）。
pub fn value_from_output(outcome: Result<CliOutput, CliRunError>) -> ForgeResult<String> {
    let output = match outcome {
        Ok(output) => output,
        Err(CliRunError::NotFound) => {
            return Err(ForgeError::new(
                codes::GLAB_NOT_INSTALLED,
                "未检测到 GitLab CLI（glab）".into(),
            ))
        }
        Err(CliRunError::Timeout) => {
            return Err(ForgeError::retryable(
                codes::GLAB_FAILED,
                "GitLab CLI 响应超时".into(),
            ))
        }
        Err(CliRunError::Io) => {
            return Err(ForgeError::new(
                codes::GLAB_FAILED,
                "无法运行 GitLab CLI".into(),
            ))
        }
    };
    if !output.success {
        let message = if output.unknown_flag() {
            "GitLab CLI 版本过旧，请升级后再导入"
        } else {
            "GitLab CLI 读取登录信息失败"
        };
        return Err(ForgeError::new(codes::GLAB_FAILED, message.into()));
    }
    Ok(output.first_line())
}

/// 是不是用浏览器（OAuth）登录的：`is_oauth2` 的值为 `true`。
pub fn is_oauth_login(value: &str) -> bool {
    value.eq_ignore_ascii_case(c::GLAB_OAUTH2_ENABLED)
}

fn token_expiring() -> ForgeError {
    ForgeError::new(
        codes::GLAB_TOKEN_EXPIRING,
        "GitLab CLI 是用浏览器登录的，令牌会被它自己定期更换，存下来的副本很快失效；请改为粘贴个人令牌"
            .into(),
    )
}

fn not_logged_in(host: &CliHost) -> ForgeError {
    ForgeError::new(
        codes::GLAB_NOT_LOGGED_IN,
        format!("GitLab CLI 没有登录 {}", host.as_str()),
    )
}

async fn read(host: &CliHost) -> ForgeResult<String> {
    // 先看登录方式：是浏览器登录的就不去读它的令牌。
    let login_kind = value_from_output(run_glab(&oauth_args(host)).await)?;
    if is_oauth_login(&login_kind) {
        return Err(token_expiring());
    }
    let token = value_from_output(run_glab(&token_args(host)).await)?;
    if token.is_empty() {
        return Err(not_logged_in(host));
    }
    Ok(token)
}

/// 读取 glab 在这台服务器上的个人令牌。
pub async fn read_token(host: &CliHost) -> ForgeResult<String> {
    let result = read(host).await;
    if let Err(error) = &result {
        tracing::info!(target: c::LOG_TARGET, stage = "glab_token", code = error.code, "glab import failed");
    }
    result
}
