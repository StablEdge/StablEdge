//! `issue_intake_accept` 的联网前置：外部来源交给 Agent 时，回拉这条待接入记下的
//! `thread_followup` 评论（Q315 后续，业务在 [`crate::issues::intake::followup_comments`]）。
//!
//! 在拿账号写锁之前做、联网时不开库；任何一步失败都不挡接入：只记 warn，段尾注明未能取回的条数。

use super::issue_store::with_store;
use crate::forge::oauth::refresh::refresh_due;
use crate::forge::store::AccountStore;
use crate::issues::forge_credential::{for_github, GithubCredEnv};
use crate::issues::intake::followup_comments::{
    all_failed, comment_ids, fetch_all, render, FollowupPlan, GithubFollowupFetcher,
};
use crate::issues::intake::handoff_rules::wants_handoff;
use crate::issues::intake::sources::github::GithubSource;
use crate::issues::intake::sources::Endpoints;
use crate::issues::intake::types::{IntakeAcceptInput, IntakeState};
use crate::issues::intake::writeback_send::github_client;
use crate::state::AppState;

const WHY_NO_REPO: &str = "not a github thread";
const WHY_NO_CREDENTIAL: &str = "github credential unavailable";
const WHY_NO_CLIENT: &str = "github client unavailable";

fn forge_store(state: &AppState) -> AccountStore {
    AccountStore::keyring(
        &state.user_root(),
        state.user_hash(),
        &state.keyring.service_name,
    )
}

/// 回拉计划：只有「外部来源、待处理、交给 Agent」才拉；读不出来按没有处理。
async fn plan_for(state: &AppState, id: &str, input: &IntakeAcceptInput) -> FollowupPlan {
    if !wants_handoff(input) {
        return FollowupPlan::default();
    }
    let id = id.to_owned();
    let planned = with_store(state.user_root(), move |conn, _| {
        let row = crate::issues::intake::store::get(conn, &id)?;
        if row.item.agent.is_some() || row.item.state != IntakeState::Pending {
            return Ok(FollowupPlan::default());
        }
        comment_ids(conn, &id)
    })
    .await;
    planned.unwrap_or_else(|error| {
        tracing::warn!(target: "issues::intake", code = %error.code, "followup plan unavailable");
        FollowupPlan::default()
    })
}

/// 回拉并拼好追加段；没有 `thread_followup` 时为 `None`。
pub(super) async fn prefetch(
    state: &AppState,
    id: &str,
    input: &IntakeAcceptInput,
) -> Option<String> {
    let plan = plan_for(state, id, input).await;
    if plan.ids.is_empty() && plan.over_limit == 0 {
        return None;
    }
    let Some(repo) = plan.repo.clone() else {
        return render(&all_failed(&plan, WHY_NO_REPO));
    };
    let forge = forge_store(state);
    // 取凭据链是同步的：联网回拉前先把快过期的设备码令牌刷新掉。
    refresh_due(&forge).await;
    let forge_for_cred = forge_store(state);
    let cred = with_store(state.user_root(), move |conn, _| {
        let env = GithubCredEnv {
            forge: Some(&forge_for_cred),
        };
        for_github(conn, &env)
    })
    .await;
    let Ok(cred) = cred else {
        return render(&all_failed(&plan, WHY_NO_CREDENTIAL));
    };
    let Ok(client) = github_client(Some(&forge), &Endpoints::default(), cred) else {
        return render(&all_failed(&plan, WHY_NO_CLIENT));
    };
    let fetcher = GithubFollowupFetcher {
        source: GithubSource::from_client(client),
        repo,
    };
    render(&fetch_all(&fetcher, &plan).await)
}
