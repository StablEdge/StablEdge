//! 外部任务准入（41-3）的「设置」一侧的宿主核心：图形版命令（`commands::issue_intake`，只在
//! GUI 宿主编译）和终端桥（`tui_bridge::manage::sync`）共用。接单的处理面（接入、拒绝、回执、回写）
//! 不在这里；外部任务来源（0.4.7 P8，只属于团队版）在 `issue_ext_source_core`。
//!
//! 凭据只读不出：校验只回成功与否和缺的权限。写操作在这里取账号写锁；联网的校验只核对作用域。

use super::issue_intake_connection::check_source;
use super::issue_store::with_store;
use crate::commands::error::CommandResult;
use crate::commands::scope_guard::{account_write_guard, require_current_scope};
use crate::forge::store::AccountStore;
use crate::issues::intake::constants::FEISHU_TEAM_ONLY;
use crate::issues::intake::credentials::IntakeConnectionCheck;
use crate::issues::intake::gate::team_edition;
use crate::issues::intake::runtime;
use crate::issues::intake::service::{self, IntakeSettingsView};
use crate::issues::intake::settings::{self, IntakeSettings};
use crate::issues::intake::types::IntakeSource;
use crate::issues::store;
use crate::state::{AccountScopeToken, AppState};

/// 账号写锁 / 作用域核对里记的操作名（沿用图形版命令名）。
mod ops {
    pub const SETTINGS_SAVE: &str = "issue_intake_settings_save";
    pub const CHECK: &str = "issue_intake_check";
}

/// 代码托管账号存储：设置视图里显示回写实际在用的 GitHub 凭据。
fn forge(state: &AppState) -> AccountStore {
    AccountStore::keyring(
        &state.user_root(),
        state.user_hash(),
        &state.keyring.service_name,
    )
}

/// 准入设置 + 版本 + 回写实际在用的凭据来源（不含令牌）。
pub async fn settings_get(state: &AppState) -> CommandResult<IntakeSettingsView> {
    let forge = forge(state);
    let team = team_edition(&state.tenant_id());
    with_store(state.user_root(), move |conn, _| {
        service::view(conn, Some(&forge), team)
    })
    .await
}

/// 保存准入设置。个人版里团队指派强制关闭；只在团队版提供的来源跟随各自的版本开关。
/// 提醒名单只由专门的命令写，这里沿用已存的；不带 `sources` 时也沿用已存的，不被空表清掉。
pub async fn settings_save(
    state: &AppState,
    token: &AccountScopeToken,
    settings: IntakeSettings,
) -> CommandResult<IntakeSettingsView> {
    let _guard = account_write_guard(state, token, ops::SETTINGS_SAVE).await?;
    let forge = forge(state);
    let team = team_edition(&state.tenant_id());
    let view = with_store(state.user_root(), move |conn, _| {
        let mut input = settings;
        if !team {
            input.feishu.enabled = input.feishu.enabled && !FEISHU_TEAM_ONLY;
            input.team.enabled = false;
        }
        let stored = settings::load(conn)?;
        input.notify_watch = stored.notify_watch;
        if input.sources.is_empty() {
            input.sources = stored.sources;
        }
        let now = store::now_ms();
        settings::save(conn, &input, now)?;
        // 指定的 GitHub 账号可能换了：本人 login 立刻跟着走，返回的视图里就是新的。
        service::follow_github_account(conn, Some(&forge), now)?;
        service::view(conn, Some(&forge), team)
    })
    .await?;
    runtime::announce(None);
    runtime::poll_now();
    Ok(view)
}

/// 立即拉一轮（补拉也走这里）。
pub fn poll_now() {
    runtime::poll_now();
}

/// 校验来源连接：只回成功与否和缺的权限。GitHub 通过时把 login 记进设置。
/// 要联网，不持账号写锁；写回 login 时再拿锁。
pub async fn check(
    state: &AppState,
    token: &AccountScopeToken,
    source: IntakeSource,
) -> CommandResult<IntakeConnectionCheck> {
    require_current_scope(state, Some(token), ops::CHECK)?;
    let current = with_store(state.user_root(), |conn, _| settings::load(conn)).await?;
    let check = check_source(state, &current, source).await?;
    if source == IntakeSource::Github && check.ok {
        let _guard = account_write_guard(state, token, ops::CHECK).await?;
        let remembered = check.clone();
        with_store(state.user_root(), move |conn, _| {
            service::remember_github_login(conn, &remembered, store::now_ms())
        })
        .await?;
    }
    Ok(check)
}
