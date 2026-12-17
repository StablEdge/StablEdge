//! 回写来源（Q175-D4）的发送出口：完成回写与接入回执按来源路由到原通道，并把结果归成
//! 回复队列的结算方式。只有瞬时错误（断网、限流、5xx）自动重试，次数用
//! `SIDE_EFFECT_MAX_ATTEMPTS`；平台拒绝（401 / 403 / 404 / 422）、目标格式不对、账号没连上
//! 直接标为 failed 等本人处理；个人版没有的来源延后（不计失败次数）。
//!
//! - GitHub：凭据经 [`for_github`] 取（只认代码托管里 github.com 的账号），
//!   在 issue / PR 下发评论，正文末尾带 41-4 的评论标记（副作用 id）。发之前先看已有评论里有没有这个标记，有就算已发：
//!   同一条回写重放（认领租约过期后重发）只会有一条评论；41-4 镜像这条回写的历史时也带同一标记，
//!   同一个 issue 上不会重复。
//! - 飞书 IM：由 `poller` 经远端控制渠道发（`channel_reply`，去重键按副作用种类派生）。
//! - 飞书项目：41-4 的回复接口，`SyncError::retryable` 决定是否重试。只在团队版（StablEdge Me 档没有任务
//!   同步，Q-604 乙）；Me 档这个来源本来就按 `team_only` 延后，走不到发送。
//! - Agent：往来源对话写一条跨对话消息（消息 id 由副作用 id 确定，重发不重复）。
//! - 团队指派、同事：第二批再接（`ShareClient::reply` 与会话租约），现在报「暂不支持」。

use super::agent_constants::AGENT_NOTICE_TARGET_GONE;
use super::poller::PollEnv;
use super::reply_queue::{ClaimedEffect, Settlement};
use super::sources::constants::{GH_PER_PAGE, GH_TEMPLATE_ISSUE_COMMENTS};
use super::sources::github_parse::parse_reply_target;
use super::sources::Endpoints;
use super::types::IntakeSource;
use super::writeback_constants::{
    BAD_TARGET, HTTP_SERVER_ERROR_MIN, PLATFORM_REJECTED, PLATFORM_UNAVAILABLE, TEAM_ONLY_DEFERRED,
    UNSUPPORTED_SOURCE, WRITEBACK_DEFER_MS, WRITEBACK_MARKER_SEPARATOR,
};
use crate::forge::accounts::connect;
use crate::forge::client::{AuthStyle, ForgeClient};
use crate::forge::constants::GITHUB_PUBLIC_HOST;
use crate::forge::store::AccountStore;
use crate::forge::types::{ForgeError, ForgePlatform, ForgeResult};
use crate::issues::codes::{
    IssueError, IssueResult, ISSUE_WRITEBACK_DEFERRED, ISSUE_WRITEBACK_FAILED,
};
use crate::issues::forge_credential::{for_github, GithubCred, GithubCredEnv};
#[cfg(not(feature = "me"))]
use crate::issues::sync::error::SyncError;
#[cfg(not(feature = "me"))]
use crate::issues::sync::feishu_project_reply;
use crate::issues::sync_shared::marker::comment_marker;
use reqwest::Method;
use serde_json::{json, Value};

/// 按这一轮的环境取 GitHub 凭据（[`for_github`]）。
pub(crate) fn cred_for(env: &PollEnv<'_>, conn: &rusqlite::Connection) -> IssueResult<GithubCred> {
    for_github(conn, &GithubCredEnv { forge: env.forge })
}

fn failure(message: impl Into<String>) -> String {
    IssueError::new(ISSUE_WRITEBACK_FAILED, message).to_string()
}

fn fatal(message: impl Into<String>) -> Settlement {
    Settlement::Fatal(failure(message))
}

/// HTTP 状态 → 结算：5xx 重试，其余（401 / 403 / 404 / 422 等）重试也没用。
pub fn settlement_for_status(status: u16) -> Settlement {
    let message = format!("{PLATFORM_REJECTED}（HTTP {status}）");
    if status >= HTTP_SERVER_ERROR_MIN {
        Settlement::Retry(failure(format!("{PLATFORM_UNAVAILABLE}（HTTP {status}）")))
    } else {
        fatal(message)
    }
}

/// forge 错误 → 结算：网络与限流（`retryable`）重试，其余失败。
pub fn settlement_for_forge(error: &ForgeError) -> Settlement {
    let text = failure(format!("{}: {}", error.code, error.message));
    if error.retryable {
        Settlement::Retry(text)
    } else {
        Settlement::Fatal(text)
    }
}

/// 41-4 同步错误 → 结算：只有瞬时错误重试。
#[cfg(not(feature = "me"))]
pub fn settlement_for_sync(error: &SyncError) -> Settlement {
    if error.transient() {
        Settlement::Retry(failure(error.to_string()))
    } else {
        fatal(error.to_string())
    }
}

/// 用取到的凭据建 GitHub 客户端（Bearer）：按代码托管账号自身的主机与设置（测试经 `api_base_override`
/// 注入）。41-3 的拉取与拒绝回复也经它建客户端（`poller`）。
pub(crate) fn client_for(env: &PollEnv<'_>, cred: GithubCred) -> ForgeResult<ForgeClient> {
    github_client(env.forge, env.endpoints, cred)
}

/// [`client_for`] 的本体：接单连接校验（命令层，没有 `PollEnv`）也用它。
pub(crate) fn github_client(
    forge: Option<&AccountStore>,
    endpoints: &Endpoints,
    cred: GithubCred,
) -> ForgeResult<ForgeClient> {
    match forge {
        Some(store) => Ok(connect(
            store,
            ForgePlatform::Github,
            GITHUB_PUBLIC_HOST,
            cred.token,
            cred.allow_insecure_http,
        )?
        .client),
        // 凭据只来自账号存储，正常到不了这里；调用方没带存储时按接单的 `Endpoints` 发。
        None => ForgeClient::new(
            &endpoints.github,
            AuthStyle::Bearer,
            cred.token,
            endpoints.allow_insecure_http,
        ),
    }
}

/// 在 GitHub issue / PR 下发回写评论；已有带同一标记的评论时不再发。
pub async fn send_github(env: &PollEnv<'_>, effect: &ClaimedEffect) -> Settlement {
    let Some((repo, number)) = parse_reply_target(&effect.target) else {
        return fatal(format!("{BAD_TARGET}：{}", effect.target));
    };
    let cred = {
        let conn = match crate::issues::store::open(env.user_root) {
            Ok(conn) => conn,
            Err(error) => return Settlement::Retry(failure(error)),
        };
        match cred_for(env, &conn) {
            Ok(cred) => cred,
            Err(error) => return fatal(error.to_string()),
        }
    };
    let client = match client_for(env, cred) {
        Ok(client) => client,
        Err(error) => return settlement_for_forge(&error),
    };
    let path = format!("/repos/{repo}/issues/{number}/comments");
    let marker = comment_marker(&effect.id);
    let existing = client
        .get(
            GH_TEMPLATE_ISSUE_COMMENTS,
            &path,
            &[("per_page", GH_PER_PAGE)],
        )
        .await;
    match existing {
        Ok(reply) if reply.is_success() => {
            let posted = reply.body.as_array().is_some_and(|items| {
                items.iter().any(|item| {
                    item.get("body")
                        .and_then(Value::as_str)
                        .is_some_and(|body| body.contains(&marker))
                })
            });
            if posted {
                return Settlement::Sent;
            }
        }
        Ok(reply) => return settlement_for_status(reply.status),
        Err(error) => return settlement_for_forge(&error),
    }
    let body = json!({ "body": format!("{}{WRITEBACK_MARKER_SEPARATOR}{marker}", effect.body) });
    match client
        .send(
            Method::POST,
            GH_TEMPLATE_ISSUE_COMMENTS,
            &path,
            &[],
            Some(&body),
        )
        .await
    {
        Ok(reply) if reply.is_success() => Settlement::Sent,
        Ok(reply) => settlement_for_status(reply.status),
        Err(error) => settlement_for_forge(&error),
    }
}

/// 只在团队版有这个来源；Me 档 [`send`] 已按 `team_only` 延后，走不到这里，到了也按不支持。
async fn send_feishu_project(env: &PollEnv<'_>, effect: &ClaimedEffect) -> Settlement {
    #[cfg(not(feature = "me"))]
    {
        let credentials = match env.secrets.feishu_project_credentials() {
            Ok(credentials) => credentials,
            Err(error) => return fatal(error.message),
        };
        match feishu_project_reply::send(env.user_root, credentials, &effect.target, &effect.body)
            .await
        {
            Ok(()) => Settlement::Sent,
            Err(error) => settlement_for_sync(&error),
        }
    }
    #[cfg(feature = "me")]
    {
        let _ = (env, effect);
        fatal(UNSUPPORTED_SOURCE)
    }
}

fn send_agent(env: &PollEnv<'_>, effect: &ClaimedEffect, now: i64) -> Settlement {
    match super::agent_notice::send(env.user_root, &effect.id, &effect.target, &effect.body, now) {
        Ok(()) => Settlement::Sent,
        Err(error) if error == AGENT_NOTICE_TARGET_GONE => fatal(error),
        Err(error) => Settlement::Retry(failure(error)),
    }
}

/// 发一条完成回写或接入回执（飞书 IM 之外的来源）。
pub async fn send(env: &PollEnv<'_>, effect: &ClaimedEffect, now: i64) -> Settlement {
    // 只在团队版提供的来源（准入表 / 平台规格表的 `team_only`）：个人版下延后，不计失败。
    if !env.team_edition && super::gate::source_rule(effect.source).team_only {
        return Settlement::Defer {
            reason: IssueError::new(ISSUE_WRITEBACK_DEFERRED, TEAM_ONLY_DEFERRED).to_string(),
            until: now + WRITEBACK_DEFER_MS,
        };
    }
    match effect.source {
        IntakeSource::Github => send_github(env, effect).await,
        IntakeSource::FeishuProject => send_feishu_project(env, effect).await,
        IntakeSource::Agent => send_agent(env, effect, now),
        // 飞书 IM 由 poller 经渠道发，走不到这里；团队指派与同事是第二批。
        IntakeSource::Feishu | IntakeSource::Team | IntakeSource::Colleague => {
            fatal(UNSUPPORTED_SOURCE)
        }
        // TODO(P6): 外部平台按规格表 `caps.writeback` 与适配器发；落地前一律不支持。
        IntakeSource::External(_) => fatal(UNSUPPORTED_SOURCE),
    }
}
