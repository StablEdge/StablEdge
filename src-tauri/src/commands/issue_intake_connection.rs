//! 外部任务准入（41-3）的来源版本门槛与连接校验，供 [`super::issue_intake`] 的
//! `issue_intake_check` 调用。凭据只读不出：校验只回成功与否和缺的权限。

use super::issue_store::with_store;
use crate::commands::error::{CommandResult, SerializableError};
use crate::forge::store::AccountStore;
use crate::issues::codes::{
    IssueError, ISSUE_INTAKE_CREDENTIAL_MISSING, ISSUE_INTAKE_SOURCE_FAILED, ISSUE_INTAKE_TEAM_ONLY,
};
use crate::issues::forge_credential::{resolve, CredFailure, GithubCred, GithubCredEnv};
use crate::issues::forge_credential_view::GithubCredentialView;
use crate::issues::intake::channel_backfill;
use crate::issues::intake::channel_check;
use crate::issues::intake::constants::FEISHU_TEAM_ONLY;
use crate::issues::intake::credentials::IntakeConnectionCheck;
use crate::issues::intake::forge_check::forge_problems;
use crate::issues::intake::gate::team_edition;
use crate::issues::intake::settings::IntakeSettings;
use crate::issues::intake::sources::github::GithubSource;
use crate::issues::intake::sources::Endpoints;
use crate::issues::intake::types::IntakeSource;
use crate::issues::intake::writeback_send::github_client;
use crate::state::AppState;

/// 外部平台的适配器还没接上时，连接校验的说明。
const EXTERNAL_CHECK_UNSUPPORTED: &str = "这个来源的连接校验还没接上";

fn require_team(state: &AppState) -> CommandResult<()> {
    if team_edition(&state.tenant_id()) {
        return Ok(());
    }
    Err(SerializableError::new(
        ISSUE_INTAKE_TEAM_ONLY,
        "飞书与团队指派只在团队版提供".to_owned(),
    ))
}

/// 飞书来源的版本门槛跟随 [`FEISHU_TEAM_ONLY`]（Q160：11-04 起个人版、2C 版也放开）。
fn require_feishu(state: &AppState) -> CommandResult<()> {
    if FEISHU_TEAM_ONLY {
        return require_team(state);
    }
    Ok(())
}

fn issue_error(error: IssueError) -> SerializableError {
    SerializableError::new(error.code, error.message)
}

fn forge_store(state: &AppState) -> AccountStore {
    AccountStore::keyring(
        &state.user_root(),
        state.user_hash(),
        &state.keyring.service_name,
    )
}

/// 在库里取 GitHub 凭据（与后台拉取同一口径）。只读，不写库。
async fn github_credential(state: &AppState) -> CommandResult<Result<GithubCred, CredFailure>> {
    let forge = forge_store(state);
    with_store(state.user_root(), move |conn, _| {
        Ok(resolve(
            conn,
            &GithubCredEnv {
                forge: Some(&forge),
            },
        ))
    })
    .await
}

/// 按来源校验连接（要联网；GitHub 先在任务库里取凭据，联网时不开库）。
pub(super) async fn check_source(
    state: &AppState,
    current: &IntakeSettings,
    source: IntakeSource,
) -> CommandResult<IntakeConnectionCheck> {
    let endpoints = Endpoints::default();
    Ok(match source {
        // Q301：GitHub 来源开着时顺带查「代码托管」的 github.com 账号（接单回执经它发），只追加具名问题、不改 `ok`。
        // 凭据与后台拉取同一口径（共用取凭据），结果里带上实际在用的来源。
        IntakeSource::Github => {
            let forge = forge_store(state);
            // 取凭据链是同步的：联网校验前先把快过期的设备码令牌刷新掉。
            crate::forge::oauth::refresh::refresh_due(&forge).await;
            let resolved = github_credential(state).await?;
            let view = GithubCredentialView::from_result(&resolved);
            let cred = resolved.map_err(|failure| {
                issue_error(IssueError::new(
                    ISSUE_INTAKE_CREDENTIAL_MISSING,
                    failure.error.message,
                ))
            })?;
            let client = github_client(Some(&forge), &endpoints, cred).map_err(|error| {
                issue_error(IssueError::new(ISSUE_INTAKE_SOURCE_FAILED, error.message))
            })?;
            let mut check = GithubSource::from_client(client)
                .check(&current.github.repos)
                .await;
            check.github_credential = Some(view);
            if current.github.enabled {
                check.problems.extend(forge_problems(&forge).await);
            }
            check
        }
        // 未选飞书账号时 `channel_check` 报 ISSUE_INTAKE_FEISHU_NOT_MIGRATED（未选择飞书账号）。
        IntakeSource::Feishu => {
            require_feishu(state)?;
            let config = state.user_config.read().await.channel_config.clone();
            let health = state.channel.lifecycle.health().await;
            let accounts_down = crate::channel::account_inbound::visible_while(&health);
            channel_check::check_accounts(
                &current.feishu,
                &config,
                &health,
                &accounts_down,
                &channel_backfill::status(),
            )
        }
        // 飞书项目的连接校验在「设置 → 连接与账号 → 任务同步」（41-4 的凭据与绑定），这里只看版本。
        IntakeSource::Team | IntakeSource::FeishuProject | IntakeSource::Colleague => {
            require_team(state)?;
            IntakeConnectionCheck {
                ok: true,
                ..Default::default()
            }
        }
        // 本机对话的 Agent，没有外部连接要校验。
        IntakeSource::Agent => IntakeConnectionCheck {
            ok: true,
            ..Default::default()
        },
        // 外部平台：先按规格表的版本开关，再报「还不能校验」（失败即关闭）。
        // TODO(P2/P4): 按 `credential`（CLI 登录态 / MCP OAuth）与适配器做真正的连接校验。
        IntakeSource::External(id) => {
            if !id.spec().edition.allows(team_edition(&state.tenant_id())) {
                return Err(SerializableError::new(
                    ISSUE_INTAKE_TEAM_ONLY,
                    "这个来源只在团队版提供".to_owned(),
                ));
            }
            return Err(issue_error(IssueError::new(
                ISSUE_INTAKE_SOURCE_FAILED,
                EXTERNAL_CHECK_UNSUPPORTED,
            )));
        }
    })
}
