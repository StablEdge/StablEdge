//! 准入校验（`issue_intake_check` 的 GitHub 分支）里对「代码托管」账号的检查（Q301）。
//!
//! 接单回执、完成回写经「设置 › 接入 › 代码托管」里的 github.com 账号发（`writeback_send::send_github`），
//! 与轮询用的「任务同步」令牌不是同一份。这里只提示、不改 `ok`、不阻止保存：
//!
//! - 本地选不到 github.com 账号、令牌缺失或已失效 → [`ISSUE_INTAKE_FORGE_ACCOUNT_MISSING`]；
//! - 账号在，但探测（`GET /user`）超时、网络或平台出错、账号索引读不了 → [`ISSUE_INTAKE_FORGE_ACCOUNT_UNVERIFIED`]，
//!   **不**当作没有账号。
//!
//! 选账号与发送同口径（`select_account` + github.com）。`detail` 只放 forge 错误码，不带消息、URL 或令牌。

use super::credentials::IntakeCheckProblem;
use super::writeback_constants::FORGE_CHECK_TIMEOUT_MS;
use crate::forge::accounts::select_account;
use crate::forge::codes;
use crate::forge::constants::GITHUB_PUBLIC_HOST;
use crate::forge::oauth::refresh::api_fresh;
use crate::forge::store::AccountStore;
use crate::forge::types::{ForgeError, ForgePlatform};
use crate::issues::codes::{
    ISSUE_INTAKE_FORGE_ACCOUNT_MISSING, ISSUE_INTAKE_FORGE_ACCOUNT_UNVERIFIED,
};
use std::time::Duration;

fn problem(code: &str, detail: &str) -> IntakeCheckProblem {
    IntakeCheckProblem {
        code: code.to_owned(),
        target: Some(GITHUB_PUBLIC_HOST.to_owned()),
        detail: Some(detail.to_owned()),
    }
}

/// 确定是「没有可用账号」的 forge 错误（没连、令牌缺失、令牌失效、设备码登录需重新登录）；
/// 其余都只是无法确认。
fn is_missing(error: &ForgeError) -> bool {
    error.code == codes::ACCOUNT_REQUIRED
        || error.code == codes::TOKEN_INVALID
        || error.code == codes::REAUTH_REQUIRED
}

fn from_forge(error: &ForgeError) -> IntakeCheckProblem {
    let code = if is_missing(error) {
        ISSUE_INTAKE_FORGE_ACCOUNT_MISSING
    } else {
        ISSUE_INTAKE_FORGE_ACCOUNT_UNVERIFIED
    };
    problem(code, error.code)
}

/// 按 [`FORGE_CHECK_TIMEOUT_MS`] 探测；没有问题时返回空列表。
pub async fn forge_problems(store: &AccountStore) -> Vec<IntakeCheckProblem> {
    forge_problems_within(store, Duration::from_millis(FORGE_CHECK_TIMEOUT_MS)).await
}

/// 同 [`forge_problems`]，时限由调用方给（测试用短时限）。
pub async fn forge_problems_within(
    store: &AccountStore,
    limit: Duration,
) -> Vec<IntakeCheckProblem> {
    let accounts = match store.list() {
        Ok(accounts) => accounts,
        Err(error) => return vec![problem(ISSUE_INTAKE_FORGE_ACCOUNT_UNVERIFIED, error.code)],
    };
    let account = match select_account(
        &accounts,
        Some(ForgePlatform::Github),
        GITHUB_PUBLIC_HOST,
        None,
    ) {
        Ok(account) => account,
        Err(error) => return vec![problem(ISSUE_INTAKE_FORGE_ACCOUNT_MISSING, error.code)],
    };
    // 设备码令牌快过期时先刷新；刷新也计入时限。
    let probe = async { api_fresh(store, &account).await?.current_user().await };
    match tokio::time::timeout(limit, probe).await {
        Ok(Ok(_)) => Vec::new(),
        Ok(Err(error)) => vec![from_forge(&error)],
        Err(_) => vec![problem(
            ISSUE_INTAKE_FORGE_ACCOUNT_UNVERIFIED,
            codes::NETWORK,
        )],
    }
}
