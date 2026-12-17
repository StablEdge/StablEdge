//! 命令层用的读写入口：列表、设置视图、连接校验后写回本人身份。列表行读时套上提醒折叠（[`with_quiet`]）
//! 与外部条目摘要（[`ext_summary`]）。

use super::credentials::IntakeConnectionCheck;
use super::ext_summary;
use super::notify_watch::{self, NotifyWatchEntry};
use super::public_types::ActorTrust;
use super::runtime;
use super::settings::{self, IntakeSettings};
use super::store::{self, IntakeRow};
use super::types::{IntakeItem, IntakeListing};
use crate::forge::store::AccountStore;
use crate::issues::codes::{
    IssueError, IssueResult, ISSUE_INTAKE_ACTOR_ID_MISSING, ISSUE_INTAKE_NOT_EXTERNAL,
};
use crate::issues::forge_credential::{follow_login, for_github, GithubCredEnv};
use crate::issues::forge_credential_view::{view_for, GithubCredentialView};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};

/// 设置页看到的准入设置：设置本身 + 版本 + GitHub 凭据来源（不含凭据）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct IntakeSettingsView {
    pub settings: IntakeSettings,
    /// 团队指派、同事转发、飞书项目只在团队版；飞书跟随 `FEISHU_TEAM_ONLY`（Q160 11-04 起放开）。
    pub team_edition: bool,
    /// 接单拉取与回写实际会用的 GitHub 凭据（代码托管账号）：来源 `forge` / `none` / `unknown`，
    /// 及对应的 login。读路径实时算，不写库；不含令牌。
    pub github_writeback_credential: GithubCredentialView,
}

/// 把提醒名单套到一行上，算出 `notify_quiet`（Q332，读时算，不落库）。
pub fn with_quiet(row: IntakeRow, watch: &[NotifyWatchEntry]) -> IntakeItem {
    let mut item = row.item;
    item.notify_quiet = notify_watch::quiet(
        item.actor_trust,
        item.source,
        row.actor_key.as_deref(),
        watch,
    );
    item
}

/// 待处理里折叠不提醒的条数：按全部待处理的外部人员的单算，不受列表分页限制。
fn quiet_pending_count(conn: &Connection, watch: &[NotifyWatchEntry]) -> IssueResult<u32> {
    let quiet = store::pending_external_keys(conn)?
        .iter()
        .filter(|(source, key)| {
            notify_watch::quiet(ActorTrust::External, *source, key.as_deref(), watch)
        })
        .count();
    Ok(u32::try_from(quiet).unwrap_or(u32::MAX))
}

/// 详情页「提醒此人 / 不再提醒」（Q332）：发起人的数字 id 只从这条记录的 `actor_trust` 事件里取，
/// 调用方给不了 id。内部人员的单报 `ISSUE_INTAKE_NOT_EXTERNAL`；只有 login 没有数字 id 的报
/// `ISSUE_INTAKE_ACTOR_ID_MISSING`（等此人下一条带 id 的单）。名单没变时不写库。返回这条的最新状态。
pub fn set_notify_watch(
    conn: &Connection,
    intake_id: &str,
    watch: bool,
    now: i64,
) -> IssueResult<IntakeItem> {
    let row = store::get(conn, intake_id)?;
    if row.item.actor_trust != ActorTrust::External {
        return Err(IssueError::new(
            ISSUE_INTAKE_NOT_EXTERNAL,
            format!("待接受记录 {intake_id} 不是外部人员的单"),
        ));
    }
    let Some(actor_id) = notify_watch::actor_id(row.actor_key.as_deref()).map(str::to_owned) else {
        return Err(IssueError::new(
            ISSUE_INTAKE_ACTOR_ID_MISSING,
            format!("待接受记录 {intake_id} 没有发起人的数字 id"),
        ));
    };
    let mut current = settings::load(conn)?;
    let login = row.item.actor.trim().to_owned();
    if notify_watch::apply(
        &mut current.notify_watch,
        row.item.source,
        &actor_id,
        &login,
        watch,
    ) {
        current = settings::save(conn, &current, now)?;
    }
    let mut item = with_quiet(row, &current.notify_watch);
    item.ext = ext_summary::summary_of(conn, &item)?;
    Ok(item)
}

pub fn listing(conn: &Connection, pending_only: bool) -> IssueResult<IntakeListing> {
    let status = runtime::status();
    let current = settings::load(conn)?;
    let watch = &current.notify_watch;
    let mut items: Vec<IntakeItem> = store::list_rows(conn, pending_only)?
        .into_iter()
        .map(|row| with_quiet(row, watch))
        .collect();
    ext_summary::attach(conn, &mut items)?;
    Ok(IntakeListing {
        items,
        pending_count: store::pending_count(conn)?,
        quiet_pending_count: quiet_pending_count(conn, watch)?,
        mode: current.mode,
        last_poll_at: status.last_poll_at,
        last_poll_error: status.last_error,
    })
}

pub fn view(
    conn: &Connection,
    forge: Option<&AccountStore>,
    team_edition: bool,
) -> IssueResult<IntakeSettingsView> {
    Ok(IntakeSettingsView {
        settings: settings::load(conn)?,
        team_edition,
        github_writeback_credential: view_for(conn, &GithubCredEnv { forge }),
    })
}

/// 设置保存后调用：任务侧指定的 GitHub 账号（`github.accountKey`）可能换了，让 `github.login` 立刻跟着
/// 实际凭据走（认 @ 我与本人评论用），不等下一轮拉取。取不到凭据时什么都不做。
pub fn follow_github_account(
    conn: &Connection,
    forge: Option<&AccountStore>,
    now: i64,
) -> IssueResult<()> {
    if let Ok(cred) = for_github(conn, &GithubCredEnv { forge }) {
        follow_login(conn, &cred, now)?;
    }
    Ok(())
}

/// GitHub 校验通过后把令牌对应的 login 写进设置（认 @ 我与本人评论用）。
pub fn remember_github_login(
    conn: &Connection,
    check: &IntakeConnectionCheck,
    now: i64,
) -> IssueResult<()> {
    let Some(login) = check.identity.as_deref() else {
        return Ok(());
    };
    let mut current = settings::load(conn)?;
    if current.github.login == login {
        return Ok(());
    }
    current.github.login = login.to_owned();
    settings::save(conn, &current, now)?;
    Ok(())
}
