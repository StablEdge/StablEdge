//! 读 GitHub CLI 在某台服务器上的登录令牌（Q333；Q-150 起不限 github.com）。
//!
//! 两处用到：用户点击「从 GitHub CLI 导入」（`commands::forge_onboard`），以及「跟随 GitHub CLI 登录」
//! 的账号在使用前核对（[`super::gh_reference`]）。
//!
//! - 执行 `gh auth token --hostname <主机> --no-refresh`：不让 gh 顺手刷新、改写它自己的存储；
//!   子进程清掉 `GH_TOKEN` / `GITHUB_TOKEN`（否则 gh 直接回显环境变量，拿到的不是 gh 的登录）；
//! - gh 给的是会被它自己定期更换的短期令牌时不要：存下来的副本很快失效（`FORGE_GH_TOKEN_EXPIRING`，
//!   界面当场给别的登录办法）；
//! - 导入时拿到的令牌交给 [`super::accounts::verify_account`] 校验身份与权限范围，再在 Keyring 另存
//!   一份副本，之后不再依赖 gh（gh 退出登录不影响已导入的账号）；
//! - 令牌和 gh 的 stderr 原文都不进日志、错误消息与返回值；日志只记阶段与错误码。

use super::cli::{self, CliHost, CliOutput, CliRunError};
use super::codes;
use super::constants as c;
use super::types::{ForgeError, ForgeResult};

/// 读令牌的参数（不带 `--no-refresh` 的旧版本 gh 见 [`token_args_legacy`]）。
pub fn token_args(host: &CliHost) -> Vec<&str> {
    vec![
        c::GH_AUTH,
        c::GH_TOKEN_SUBCOMMAND,
        c::GH_HOSTNAME_FLAG,
        host.as_str(),
        c::GH_NO_REFRESH_FLAG,
    ]
}

/// 旧版本 gh 不认识 `--no-refresh`；这些版本也没有可刷新令牌，不带该参数不会触发刷新。
pub fn token_args_legacy(host: &CliHost) -> Vec<&str> {
    let mut args = token_args(host);
    args.pop();
    args
}

/// 运行一次 gh（`args` 为固定白名单参数加主机）。
pub async fn run_gh(args: &[&str]) -> Result<CliOutput, CliRunError> {
    cli::run(c::GH_PROGRAM, args, c::GH_CLEARED_ENV, c::GH_EXTRA_ENV).await
}

fn not_logged_in(host: &CliHost) -> ForgeError {
    ForgeError::new(
        codes::GH_NOT_LOGGED_IN,
        format!("GitHub CLI 没有登录 {}", host.as_str()),
    )
}

/// 从 gh 的输出取令牌；失败映射为明确的错误码（消息不含 stderr 原文）。
pub fn token_from_output(
    outcome: Result<CliOutput, CliRunError>,
    host: &CliHost,
) -> ForgeResult<String> {
    let output = match outcome {
        Ok(output) => output,
        Err(CliRunError::NotFound) => {
            return Err(ForgeError::new(
                codes::GH_NOT_INSTALLED,
                "未检测到 GitHub CLI（gh）".into(),
            ))
        }
        Err(CliRunError::Timeout) => {
            return Err(ForgeError::retryable(
                codes::GH_FAILED,
                "GitHub CLI 响应超时".into(),
            ))
        }
        Err(CliRunError::Io) => {
            return Err(ForgeError::new(
                codes::GH_FAILED,
                "无法运行 GitHub CLI".into(),
            ))
        }
    };
    if !output.success {
        if c::GH_NOT_LOGGED_IN_MARKERS
            .iter()
            .any(|m| output.stderr_contains(m))
        {
            return Err(not_logged_in(host));
        }
        let message = if output.unknown_flag() {
            "GitHub CLI 版本过旧，请升级后再试"
        } else {
            "GitHub CLI 读取令牌失败"
        };
        return Err(ForgeError::new(codes::GH_FAILED, message.into()));
    }
    let token = output.first_line();
    if token.is_empty() {
        return Err(not_logged_in(host));
    }
    let short_lived = output.stderr_contains(c::GH_EXPIRING_MARKER)
        || c::GH_SHORT_LIVED_PREFIXES
            .iter()
            .any(|p| token.starts_with(p));
    if short_lived {
        return Err(ForgeError::new(
            codes::GH_TOKEN_EXPIRING,
            "GitHub CLI 的令牌会被它自己定期更换，存下来的副本很快失效；请改用别的登录办法".into(),
        ));
    }
    Ok(token)
}

/// 读取 gh 在这台服务器上的令牌（旧版本 gh 不认识 `--no-refresh` 时去掉该参数重试一次）。
pub async fn read_token(host: &CliHost) -> ForgeResult<String> {
    read_token_traced(host).await.0
}

/// 同 [`read_token`]，另外带出 gh 没跑起来或没跑完的原因（跑完了为 `None`，不管它答的是什么）。
pub async fn read_token_traced(host: &CliHost) -> (ForgeResult<String>, Option<CliRunError>) {
    let first = run_gh(&token_args(host)).await;
    let outcome = match first {
        Ok(output) if output.unknown_flag() => run_gh(&token_args_legacy(host)).await,
        other => other,
    };
    let run_error = outcome.as_ref().err().copied();
    let result = token_from_output(outcome, host);
    if let Err(error) = &result {
        tracing::info!(target: c::LOG_TARGET, stage = "gh_token", code = error.code, "gh token unavailable");
    }
    (result, run_error)
}
