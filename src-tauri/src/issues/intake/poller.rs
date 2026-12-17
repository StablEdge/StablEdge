//! 一轮轮询：拉 GitHub → 进准入 → 研判 → 发回复。运行时循环见 [`super::runtime`]，这里不依赖
//! Tauri，测试直接调 [`tick`]。飞书派任务不在这里拉：经远端控制渠道实时到达（`channel_hook`），
//! 离线补拉见 `channel_backfill`；这里只经渠道发它的回复。
//!
//! 补拉：每个来源按游标拉，读取时把游标往回退 [`CURSOR_REWIND_MS`]（防时钟偏差与分页边界漏单），
//! 重叠窗口里的旧触发算出同一个确定性 id，落库时按重复丢弃。启动后第一轮就是补拉。
//! 数据库只在不跨 await 的短区间里打开；数据写进开始这一轮时那个账号的库。

use super::channel_reply::{self, ChannelReplier};
use super::constants::{CURSOR_REWIND_MS, INITIAL_LOOKBACK_MS, JUDGE_PER_TICK};
use super::credentials::IntakeSecrets;
use super::dedupe_key::EffectKind;
use super::flow::{apply_judgement, submit_trigger, IntakeContext, JudgeEffect};
use super::judge::{self, request_for};
use super::judge_client::JudgeBackend;
use super::public_types::RepoAccess;
use super::reply_queue::{ClaimedEffect, Settlement};
use super::settings::{self, IntakeSettings};
use super::sources::github::GithubSource;
use super::sources::{Endpoints, Pulled};
use super::store;
use super::types::{IntakeOutcome, IntakeSource};
use super::writeback_send::{client_for, cred_for};
use crate::forge::store::AccountStore;
use crate::issues::codes::{IssueError, IssueResult, ISSUE_INTAKE_SOURCE_FAILED};
use crate::issues::forge_credential::follow_login;
use crate::issues::mandate::Policy;
#[cfg(not(feature = "me"))]
use crate::issues::sync::feishu_project_reply;
use std::path::Path;

/// 一轮需要的环境。
pub struct PollEnv<'a> {
    pub user_root: &'a Path,
    pub team_edition: bool,
    pub secrets: &'a IntakeSecrets,
    pub endpoints: &'a Endpoints,
    /// sidecar 还没起来时为 `None`，这一轮不研判。
    pub judge: Option<&'a dyn JudgeBackend>,
    pub policy: &'a Policy,
    /// 飞书来源的回复经远端控制渠道发；`None` 时这类回复延后（不计失败）。
    pub channel: Option<&'a dyn ChannelReplier>,
    /// 代码托管账号（GitHub 的拉取与回写都用它，Q175-D4）；`None` 时按没有账号处理，取不到凭据。
    pub forge: Option<&'a AccountStore>,
}

pub use super::tick_report::TickReport;

fn source_key(source: IntakeSource, target: &str) -> String {
    format!("{}:{target}", source.as_str())
}

fn since(user_root: &Path, key: &str, now: i64) -> IssueResult<i64> {
    let conn = crate::issues::store::open(user_root).map_err(store_err)?;
    Ok(store::cursor(&conn, key)?.map_or(now - INITIAL_LOOKBACK_MS, |c| c - CURSOR_REWIND_MS))
}

pub(super) fn store_err(message: String) -> crate::issues::codes::IssueError {
    crate::issues::codes::IssueError::new(crate::issues::codes::ISSUE_STORE_FAILED, message)
}

/// 把一次拉取的结果送进准入并推进游标。
fn ingest(
    env: &PollEnv<'_>,
    key: &str,
    pulled: Pulled,
    now: i64,
    report: &mut TickReport,
) -> IssueResult<()> {
    let mut conn = crate::issues::store::open(env.user_root).map_err(store_err)?;
    let mut ctx = IntakeContext {
        conn: &mut conn,
        team_edition: env.team_edition,
        policy: env.policy,
        now,
    };
    for trigger in pulled.triggers {
        match submit_trigger(&mut ctx, trigger)? {
            IntakeOutcome::Queued { intake_id } => report.queued.push(intake_id),
            IntakeOutcome::Duplicate { .. } => report.duplicates += 1,
            IntakeOutcome::Filtered { .. } => {}
        }
    }
    if let Some(high) = pulled.high_water_ms {
        store::advance_cursor(&conn, key, high, now)?;
    }
    Ok(())
}

async fn pull_github(
    env: &PollEnv<'_>,
    s: &IntakeSettings,
    now: i64,
    report: &mut TickReport,
) -> IssueResult<()> {
    if !s.github.enabled || s.github.repos.is_empty() {
        return Ok(());
    }
    for repo in &s.github.repos {
        let (source, login) = match github_for(env, now) {
            Ok(pair) => pair,
            Err(error) => {
                report.errors.push(format!("{repo}: {}", error.message));
                continue;
            }
        };
        // 凭据里没有 login 时沿用设置里的。
        let login = if login.trim().is_empty() {
            s.github.login.clone()
        } else {
            login
        };
        let key = source_key(IntakeSource::Github, repo);
        let from = since(env.user_root, &key, now)?;
        let open_to_all = s.github.access_of(repo) == RepoAccess::Public;
        match source.pull(repo, &login, from, open_to_all).await {
            Ok(pulled) => ingest(env, &key, pulled, now, report)?,
            Err(error) => report.errors.push(format!("{repo}: {}", error.message)),
        }
    }
    Ok(())
}

/// 取凭据并建拉取客户端；先把账号的 login 写回设置，让门禁认「@ 我」与「本人发的评论」跟着实际身份
/// （防回写评论又被当成新派单）。
fn github_for(env: &PollEnv<'_>, now: i64) -> IssueResult<(GithubSource, String)> {
    let cred = {
        let conn = crate::issues::store::open(env.user_root).map_err(store_err)?;
        let cred = cred_for(env, &conn)?;
        follow_login(&conn, &cred, now)?;
        cred
    };
    let login = cred.login.clone();
    let client = client_for(env, cred)
        .map_err(|e| IssueError::new(ISSUE_INTAKE_SOURCE_FAILED, e.message))?;
    Ok((GithubSource::from_client(client), login))
}

async fn run_judging(
    env: &PollEnv<'_>,
    s: &IntakeSettings,
    now: i64,
    report: &mut TickReport,
) -> IssueResult<()> {
    let Some(backend) = env.judge else {
        return Ok(());
    };
    let claimed = {
        let mut conn = crate::issues::store::open(env.user_root).map_err(store_err)?;
        judge::claim(&mut conn, now, JUDGE_PER_TICK)?
    };
    for id in claimed {
        let request = {
            let conn = crate::issues::store::open(env.user_root).map_err(store_err)?;
            request_for(&store::get(&conn, &id)?).with_model(s.judge_model_key.clone())
        };
        let raw = backend.judge(request).await;
        // 只记码与 id，不记错误文本与外部原文。
        let code = raw
            .as_ref()
            .err()
            .and_then(|e| e.code.clone())
            .unwrap_or_default();
        let mut conn = crate::issues::store::open(env.user_root).map_err(store_err)?;
        match apply_judgement(&mut conn, &id, raw, env.policy, now)? {
            JudgeEffect::AutoAccepted(issue_id) => {
                report.judged += 1;
                report.auto_accepted.push(issue_id);
            }
            JudgeEffect::Recorded => report.judged += 1,
            JudgeEffect::Failed => {
                tracing::warn!(code = %code, intake_id = %id, "intake judge failed");
                report.judged += 1;
                report.judge_failed += 1;
            }
            JudgeEffect::Deferred => {
                tracing::warn!(code = %code, intake_id = %id, "intake judge deferred");
                report.judged += 1;
                report.judge_deferred += 1;
            }
            JudgeEffect::Skipped => {}
        }
    }
    Ok(())
}

/// 飞书来源：一律经远端控制渠道发；还没选飞书账号时由 `channel_reply::send` 延后。
async fn send_feishu(
    env: &PollEnv<'_>,
    s: &IntakeSettings,
    effect: &ClaimedEffect,
    now: i64,
) -> Settlement {
    let link = crate::issues::store::open(env.user_root)
        .map_err(store_err)
        .and_then(|conn| store::get(&conn, &effect.intake_id));
    match link {
        Ok(row) => channel_reply::send(env.channel, &s.feishu, effect, &row.item.link, now).await,
        Err(error) => Settlement::Retry(error.to_string()),
    }
}

/// 按来源发一条已认领的回复（[`super::reply_drain::drain_replies`] 调）。
pub(super) async fn send_one(
    env: &PollEnv<'_>,
    s: &IntakeSettings,
    effect: &ClaimedEffect,
    now: i64,
) -> Settlement {
    if effect.source == IntakeSource::Feishu {
        return send_feishu(env, s, effect, now).await;
    }
    if effect.kind != EffectKind::RejectNotice {
        return super::writeback_send::send(env, effect, now).await;
    }
    let result = send_other(env, effect, now).await;
    result.map_or_else(Settlement::Retry, |()| Settlement::Sent)
}

async fn send_other(env: &PollEnv<'_>, effect: &ClaimedEffect, now: i64) -> Result<(), String> {
    match effect.source {
        IntakeSource::Github => {
            let cred = {
                let conn = crate::issues::store::open(env.user_root)?;
                cred_for(env, &conn).map_err(|e| e.to_string())?
            };
            let client = client_for(env, cred).map_err(|e| e.message)?;
            GithubSource::from_client(client)
                .comment(&effect.target, &effect.body)
                .await
        }
        // 飞书项目只在团队版（回复走 41-4 任务同步的接口）；Me 档没有这个来源的回复通道。
        IntakeSource::FeishuProject => {
            #[cfg(not(feature = "me"))]
            {
                let credentials = env
                    .secrets
                    .feishu_project_credentials()
                    .map_err(|e| e.message)?;
                feishu_project_reply::send(env.user_root, credentials, &effect.target, &effect.body)
                    .await
                    .map_err(|e| e.message)
            }
            #[cfg(feature = "me")]
            {
                let _ = &env.secrets;
                Err(String::from(NO_REPLY_CHANNEL))
            }
        }
        IntakeSource::Agent => {
            super::agent_notice::send(env.user_root, &effect.id, &effect.target, &effect.body, now)
        }
        // TODO(P6): 外部平台的拒绝通知按规格表 `caps.writeback.comment` 经适配器发。
        IntakeSource::Feishu
        | IntakeSource::Team
        | IntakeSource::Colleague
        | IntakeSource::External(_) => Err(String::from(NO_REPLY_CHANNEL)),
    }
}

const NO_REPLY_CHANNEL: &str = "这个来源没有回复通道";

/// 一轮：拉 GitHub、研判、发回复。单个来源失败只记进报告，不影响其它步骤。
pub async fn tick(env: &PollEnv<'_>, now: i64) -> TickReport {
    let mut report = TickReport::default();
    let loaded = crate::issues::store::open(env.user_root)
        .map_err(store_err)
        .and_then(|conn| settings::load(&conn));
    let s = match loaded {
        Ok(s) => s,
        Err(error) => {
            report.errors.push(error.message);
            return report;
        }
    };
    if let Err(error) = pull_github(env, &s, now, &mut report).await {
        report.errors.push(error.message);
    }
    if let Err(error) = run_judging(env, &s, now, &mut report).await {
        report.errors.push(error.message);
    }
    if let Err(error) = super::reply_drain::drain_replies(env, now, &mut report).await {
        report.errors.push(error.message);
    }
    report
}
