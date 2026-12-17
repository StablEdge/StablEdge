//! 公开仓库接单（Q308）的第一层判定，包在 [`super::gate::admit_with`] 外面。
//!
//! - 私有仓库（缺省）、非 GitHub 来源、本人提交的同事触发：原样交给 `gate`，行为不变；
//! - 公开仓库里机器人与按名字列在白名单里的人：也原样交给 `gate`（机器人仍只认 bot 名单）；
//! - 公开仓库里其他人（含只靠 `github:*` 放行的）按外部人员：新开的 issue 不要求 @，评论只收
//!   @ 我的；没 @ 我的评论只在所在 issue 还有待接入时并进那一行（记一条 `thread_followup`，
//!   不另起一行、不占限流名额），已是任务或不认识的 issue 一律不收（审查遗留 #2）；
//!   强度固定推断、档位封顶 [`EXTERNAL_CAP_TIER`]、
//!   按 [`EXTERNAL_MAX_PER_ACTOR_REPO`] / [`EXTERNAL_MAX_PER_REPO`] 限流。
//!
//! 和 `gate` 一样只看结构化字段，不读正文。入列后由 [`mark`] 追加一条 `actor_trust` 准入事件，
//! 「外部人员」标签、不自动接入、不回拒绝通知、限流计数都认这条事件。

use super::gate::{self, Admission, TriggerOrigin};
use super::public_constants::{
    ACTOR_KEY_ID_PREFIX, ACTOR_KEY_LOGIN_PREFIX, EVENT_KIND_ACTOR_TRUST, EXTERNAL_CAP_TIER,
    EXTERNAL_MAX_PER_ACTOR_REPO, EXTERNAL_MAX_PER_REPO, EXTERNAL_ORIGIN_NOTE_CLOSE,
    EXTERNAL_ORIGIN_NOTE_MENTION, EXTERNAL_ORIGIN_NOTE_OPEN, EXTERNAL_ORIGIN_SOURCE_GITHUB,
    EXTERNAL_RATE_WINDOW_MS, RATE_LIMIT_LOG_CODE, RATE_LIMIT_LOG_PLATFORM, TRUST_DETAIL_ACTOR_KEY,
    TRUST_DETAIL_REPO, TRUST_DETAIL_TRUST,
};
use super::public_types::{ActorTrust, RepoAccess};
use super::settings::{listed, IntakeSettings};
use super::sources::constants::{GH_ISSUE_SEPARATOR, GH_THREAD_PREFIX};
use super::store::{self, event_kind, IntakeRow};
use super::trigger_id::trigger_id;
use super::types::{
    ExternalTrigger, FilterReason, IntakeMode, IntakeSource, IntakeState, IntakeStrength,
};
use crate::issues::codes::IssueResult;
use crate::issues::mandate::Policy;
use rusqlite::{params, Connection, OptionalExtension};

/// 外部人员的单入列后要记下的标记（限流按它计数）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExternalMark {
    /// 小写的 `owner/repo`。
    pub repo: String,
    /// 限流用的发起人身份，见 [`actor_key`]。
    pub actor_key: String,
}

/// 第一层放行的两种结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Passed {
    /// 放行入列，带上外部标记（内部人员为 `None`）。
    Admitted(Admission, Option<ExternalMark>),
    /// 外部人员在有待接入的 issue 下没 @ 我的评论：已并进这条待接入（带它的 id），不另起一行。
    FollowedUp(String),
}

/// 第一层结论。
pub type PublicAdmission = Result<Passed, FilterReason>;

/// GitHub 触发所在的仓库：外部线程 `github:owner/repo#n` 去掉前缀与 issue 号。
pub fn repo_of(trigger: &ExternalTrigger) -> Option<String> {
    if trigger.source != IntakeSource::Github {
        return None;
    }
    let rest = trigger
        .external_thread_id
        .trim()
        .strip_prefix(GH_THREAD_PREFIX)?;
    let (repo, _) = rest.rsplit_once(GH_ISSUE_SEPARATOR)?;
    repo.contains('/').then(|| repo.to_owned())
}

/// 限流用的发起人身份：有 GitHub 数字 id 用 `id:<n>`（改名不变），没有退回 `login:<小写 login>`。
pub fn actor_key(trigger: &ExternalTrigger) -> String {
    match trigger
        .actor_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
    {
        Some(id) => format!("{ACTOR_KEY_ID_PREFIX}{id}"),
        None => format!(
            "{ACTOR_KEY_LOGIN_PREFIX}{}",
            trigger.actor.trim().to_lowercase()
        ),
    }
}

/// 这条触发是否落在设成公开的仓库里（只认外部来路的 GitHub 触发）。
fn public_repo(
    trigger: &ExternalTrigger,
    settings: &IntakeSettings,
    origin: TriggerOrigin,
) -> Option<String> {
    let repo = repo_of(trigger).filter(|_| origin == TriggerOrigin::External)?;
    (settings.github.access_of(&repo) == RepoAccess::Public).then_some(repo)
}

/// 第一层判定的环境：版本、策略、来路与本机时间（限流窗口按它算）。
pub struct GateEnv<'a> {
    pub team_edition: bool,
    pub policy: &'a Policy,
    pub origin: TriggerOrigin,
    pub now: i64,
}

/// 第一层判定（含公开仓库）。私有仓库与内部人员的结论与 [`gate::admit_with`] 完全一致。
pub fn admit(
    conn: &Connection,
    trigger: &ExternalTrigger,
    settings: &IntakeSettings,
    env: &GateEnv<'_>,
) -> IssueResult<PublicAdmission> {
    let (team_edition, policy, origin) = (env.team_edition, env.policy, env.origin);
    let member = || {
        gate::admit_with(trigger, settings, team_edition, policy, origin)
            .map(|a| Passed::Admitted(a, None))
    };
    let Some(repo) = public_repo(trigger, settings, origin) else {
        return Ok(member());
    };
    let actor = trigger.actor.trim();
    if trigger.actor_is_bot || listed(&settings.allowlist, trigger.source, actor, false) {
        return Ok(member());
    }
    admit_external(conn, trigger, settings, env, repo)
}

fn admit_external(
    conn: &Connection,
    trigger: &ExternalTrigger,
    settings: &IntakeSettings,
    env: &GateEnv<'_>,
    repo: String,
) -> IssueResult<PublicAdmission> {
    if !settings.source_enabled(trigger.source) {
        return Ok(Err(FilterReason::SourceDisabled));
    }
    let actor = trigger.actor.trim();
    if gate::self_actor(settings, trigger.source).is_some_and(|me| me.eq_ignore_ascii_case(actor)) {
        return Ok(Err(FilterReason::SelfAuthored));
    }
    // 没 @ 我的评论：所在 issue 还有待接入才收（并进那一行）；已是任务的补充不进任务历史，直接不收。
    let chatter = !trigger.comment_id.trim().is_empty() && !trigger.mentioned_or_dm;
    let pending = if chatter {
        pending_in_thread(conn, trigger)?
    } else {
        None
    };
    if chatter && pending.is_none() {
        return Ok(Err(FilterReason::NotDirected));
    }
    // 外部人员的单强度固定为推断：off 模式下推断的触发一律不接。
    if settings.mode == IntakeMode::Off {
        return Ok(Err(FilterReason::ModeOff));
    }
    if let Some(intake_id) = pending {
        let id = follow_up(conn, trigger, intake_id, env.now)?;
        return Ok(Ok(Passed::FollowedUp(id)));
    }
    let admission = Admission {
        strength: IntakeStrength::Inferred,
        cap_tier: gate::cap_tier(trigger.source, env.policy).min(EXTERNAL_CAP_TIER),
    };
    // 已经入过列的同一触发交给入列去重（报 Duplicate），不占限流名额。
    if store::find(conn, &trigger_id(trigger))?.is_some() {
        return Ok(Ok(Passed::Admitted(admission, None)));
    }
    let mark = ExternalMark {
        repo: repo.to_lowercase(),
        actor_key: actor_key(trigger),
    };
    if rate_limited(conn, &mark, env.now)? {
        return Ok(Err(FilterReason::RateLimited));
    }
    Ok(Ok(Passed::Admitted(admission, Some(mark))))
}

/// 所在 issue 最早的一条待接入（只认 Pending；已接入成任务的不算）。
fn pending_in_thread(conn: &Connection, trigger: &ExternalTrigger) -> IssueResult<Option<String>> {
    Ok(conn
        .query_row(
            "SELECT id FROM issue_intake WHERE source = ?1 AND external_thread_id = ?2
                 AND state = ?3 ORDER BY created_at, rowid LIMIT 1",
            params![
                trigger.source.as_str(),
                trigger.external_thread_id.trim(),
                IntakeState::Pending.as_str()
            ],
            |row| row.get(0),
        )
        .optional()?)
}

/// 把没 @ 我的评论并进待接入：追加一条 `thread_followup`（detail 只有 comment_id，不存正文），
/// 同一条评论只记一次。这条评论按旧口径已单独入过列时报那一行，不再记事件。
fn follow_up(
    conn: &Connection,
    trigger: &ExternalTrigger,
    intake_id: String,
    now: i64,
) -> IssueResult<String> {
    let own = trigger_id(trigger);
    if store::find(conn, &own)?.is_some() {
        return Ok(own);
    }
    let comment_id = trigger.comment_id.trim();
    let recorded = conn
        .query_row(
            "SELECT 1 FROM issue_intake_event WHERE intake_id = ?1 AND kind = ?2 AND detail = ?3
                 LIMIT 1",
            params![intake_id, event_kind::THREAD_FOLLOWUP, comment_id],
            |_| Ok(()),
        )
        .optional()?
        .is_some();
    if !recorded {
        store::add_event(
            conn,
            &intake_id,
            event_kind::THREAD_FOLLOWUP,
            comment_id,
            now,
        )?;
    }
    Ok(intake_id)
}

/// 最近一个窗口内这个仓库（`actor_key` 有值时只数这个人）入列的外部人员的单。
pub fn recent_count(
    conn: &Connection,
    repo: &str,
    actor_key: Option<&str>,
    now: i64,
) -> IssueResult<i64> {
    Ok(conn.query_row(
        "SELECT COUNT(*) FROM issue_intake_event
         WHERE kind = ?1 AND at > ?2 AND json_valid(detail)
           AND json_extract(detail, ?3) = ?4
           AND (?5 IS NULL OR json_extract(detail, ?6) = ?5)",
        params![
            EVENT_KIND_ACTOR_TRUST,
            now - EXTERNAL_RATE_WINDOW_MS,
            format!("$.{TRUST_DETAIL_REPO}"),
            repo,
            actor_key,
            format!("$.{TRUST_DETAIL_ACTOR_KEY}")
        ],
        |row| row.get(0),
    )?)
}

/// 两档限流：同一个人在同一个仓库、同一个仓库合计。窗口按入列时的本机时间算（不信来源时间）。
/// 超限记一条 info 日志：只有平台、仓库、原因码，不记正文与发起人。
fn rate_limited(conn: &Connection, mark: &ExternalMark, now: i64) -> IssueResult<bool> {
    let per_actor = recent_count(conn, &mark.repo, Some(&mark.actor_key), now)?;
    let per_repo = recent_count(conn, &mark.repo, None, now)?;
    let limited = per_actor >= EXTERNAL_MAX_PER_ACTOR_REPO || per_repo >= EXTERNAL_MAX_PER_REPO;
    if limited {
        tracing::info!(
            platform = RATE_LIMIT_LOG_PLATFORM,
            repo = %mark.repo,
            code = RATE_LIMIT_LOG_CODE,
            "issues intake: external trigger rate limited"
        );
    }
    Ok(limited)
}

/// 外部人员的单入列后追加 `actor_trust` 准入事件（与入列在同一事务里）。detail 不含正文。
pub fn mark(conn: &Connection, intake_id: &str, mark: &ExternalMark, now: i64) -> IssueResult<()> {
    let detail = serde_json::json!({
        TRUST_DETAIL_TRUST: ActorTrust::External.as_str(),
        TRUST_DETAIL_REPO: mark.repo,
        TRUST_DETAIL_ACTOR_KEY: mark.actor_key,
    });
    store::add_event(
        conn,
        intake_id,
        EVENT_KIND_ACTOR_TRUST,
        &detail.to_string(),
        now,
    )
}

/// 这条待接入是不是外部人员的单。
pub fn is_external(conn: &Connection, intake_id: &str) -> IssueResult<bool> {
    Ok(conn
        .query_row(
            "SELECT 1 FROM issue_intake_event WHERE intake_id = ?1 AND kind = ?2 LIMIT 1",
            params![intake_id, EVENT_KIND_ACTOR_TRUST],
            |_| Ok(()),
        )
        .optional()?
        .is_some())
}

/// 外部人员的单写进任务描述开头的来源标注；内部人员为 `None`。
pub fn origin_note(row: &IntakeRow) -> Option<String> {
    (row.item.actor_trust == ActorTrust::External).then(|| {
        format!(
            "{EXTERNAL_ORIGIN_NOTE_OPEN}{EXTERNAL_ORIGIN_SOURCE_GITHUB}{EXTERNAL_ORIGIN_NOTE_MENTION}{}{EXTERNAL_ORIGIN_NOTE_CLOSE}",
            row.item.actor.trim()
        )
    })
}
