//! 外部交接任务越档动作的一次性放行（Q196）。
//!
//! 外部来源、本人接入并交给 Agent 的任务（[`is_external_handoff`]）被 [`super::gate`] 拦下越档动作后，
//! 本人批准（只有图形版的宿主命令 `issue_escalation_decide` → `issue_todo_core::escalation_decide` →
//! [`super::review::decide_escalation`] 能批；终端桥只能驳回）
//! 只放行**刚才被拦下的那一次**，不再补签长期授权；下一次同类动作重新拦下、转「等我审」、写审计。
//!
//! - 存储：放行记在只追加的 `issue_audit`（触发器挡住 UPDATE / DELETE），不新增表、不升 schema。
//!   批准时追加一行 [`audit::KIND_ONE_SHOT_GRANTED`]（行 id 即放行 id，`tier` = 被拦档位，
//!   `reason` = 指纹，`detail` = 被拦动作原文）；gate 用掉时在同一事务里追加一行
//!   [`audit::KIND_ONE_SHOT_CONSUMED`]（`detail` = 放行 id）。重启后消费记录还在，放行不会复活。
//! - 只认任务最近一条放行：没被消费，且任务 id、档位、指纹三项全中（[`admits`]）；整次检查通过后
//!   才记消费（[`consume`]），链上别的任务把这次拦下时不消费。更早的放行被后来的批准顶掉。
//! - 同一次 shell 调用里，gate 认出的放行（[`Pass`]）沿调用链往下传：随后的提交守门复用它
//!   （[`Pass::covers`]，不重复消费），执行层推送阻断只认本次调用带进来的 [`ExecPass`]，不回库里复查。
//! - 动作原文超长、被 gate 截断过的（[`is_truncated`]，见 [`super::one_shot_fingerprint`]）不发放、不认放行。
//! - 非外部交接任务不走这里：本人批准仍补签授权，行为不变。

use super::audit;
use super::codes::{IssueError, IssueResult, ReasonCode, ISSUE_STATE, ISSUE_TIER_NOT_GRANTABLE};
use super::intake::external_accept::is_external_handoff;
pub use super::one_shot_fingerprint::{clip_detail, fingerprint, is_truncated};
use super::store::new_id;
use super::tier::Tier;
use rusqlite::{params, Connection, OptionalExtension};

/// 一次已被 gate 认出的放行。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pass {
    pub issue_id: String,
    pub pass_id: String,
    pub tier: Tier,
    pub fingerprint: String,
}

impl Pass {
    /// 同一次调用里随后的检查能否复用这次放行：同一任务、同一指纹，档位不高于已放行的档位
    /// （如 `git commit && git push` 按推送档放行后，同一条命令的提交检查）。
    pub fn covers(&self, issue_id: &str, tier: Tier, fingerprint: &str) -> bool {
        self.issue_id == issue_id && self.fingerprint == fingerprint && tier <= self.tier
    }
}

/// 把 `new` 补进 `held` 的副本（按放行 id 去重）。
pub fn merge(held: &[Pass], new: Vec<Pass>) -> Vec<Pass> {
    let mut all = held.to_vec();
    for pass in new {
        if !all.iter().any(|p| p.pass_id == pass.pass_id) {
            all.push(pass);
        }
    }
    all
}

/// 交给执行层的放行：本次 shell 调用的命令指纹 + gate 在本次调用里认出并已消费的放行。只在内存里随
/// 同一次调用传递，不落库、不跨调用，执行层不回库复查。放行只在 gate 整次通过时才返回
/// （[`super::gate::check_with`]），有一条覆盖推送档就说明归属链上每个 open 任务都已允许这次推送。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ExecPass {
    fingerprint: String,
    passes: Vec<Pass>,
}

impl ExecPass {
    /// 只有任务域内（gate 认出放行之后）能造；路由与执行层只能拿到、不能造。
    /// 命令超长（[`is_truncated`]）时不带任何放行，`covers_push` 恒为假。
    pub(super) fn new(command: &str, passes: Vec<Pass>) -> Self {
        if is_truncated(&clip_detail(command)) {
            return Self::default();
        }
        Self {
            fingerprint: fingerprint(command),
            passes,
        }
    }

    /// 这次调用里没有认出任何放行。
    #[cfg(test)]
    pub fn is_empty(&self) -> bool {
        self.passes.is_empty()
    }

    /// 这次调用里本人已放行这条命令的推送（放行档位不低于推送档、指纹是这条命令）。
    pub fn covers_push(&self) -> bool {
        self.passes
            .iter()
            .any(|p| p.tier >= Tier::PushPr && p.fingerprint == self.fingerprint)
    }
}

/// 本人批准被拦下的这一次：追加一条放行，返回放行 id。只由 [`super::review::decide_escalation`] 调用。
/// 原文被截断过（[`is_truncated`]）时拒绝；`decide_escalation` 先判断、不会走到这里。
pub(super) fn grant(
    conn: &Connection,
    issue_id: &str,
    tier: Tier,
    detail: &str,
    now: i64,
) -> IssueResult<String> {
    if !tier.grantable() {
        return Err(IssueError::new(
            ISSUE_TIER_NOT_GRANTABLE,
            format!("档位 {} 不能放行", tier.as_str()),
        ));
    }
    if is_truncated(detail) {
        return Err(IssueError::new(ISSUE_STATE, "动作原文超长，不能一次性放行"));
    }
    let id = new_id();
    audit::record_as(
        conn,
        &id,
        &audit::Entry {
            issue_id,
            kind: audit::KIND_ONE_SHOT_GRANTED,
            mandate_id: None,
            tier: Some(tier),
            allowed: true,
            reason: &fingerprint(detail),
            detail,
        },
        now,
    )?;
    Ok(id)
}

/// 本人批准了、但原文被截断过（[`is_truncated`]）：不发放行，只追加一条
/// [`audit::KIND_ONE_SHOT_REFUSED`]。之后同一动作仍被拦下、转「等我审」。
pub(super) fn refuse_truncated(
    conn: &Connection,
    issue_id: &str,
    tier: Tier,
    detail: &str,
    now: i64,
) -> IssueResult<()> {
    audit::record(
        conn,
        &audit::Entry {
            issue_id,
            kind: audit::KIND_ONE_SHOT_REFUSED,
            mandate_id: None,
            tier: Some(tier),
            allowed: false,
            reason: audit::KIND_ONE_SHOT_REFUSED,
            detail,
        },
        now,
    )
}

/// 任务最近一条放行（放行 id、档位、指纹）；最近一条已被消费或没有放行时为 `None`。
fn latest_unconsumed(
    conn: &Connection,
    issue_id: &str,
) -> IssueResult<Option<(String, Option<Tier>, String)>> {
    let found: Option<(String, Option<String>, String, bool)> = conn
        .query_row(
            "SELECT g.id, g.tier, g.reason,
                    EXISTS(SELECT 1 FROM issue_audit c
                           WHERE c.issue_id = g.issue_id AND c.kind = ?3 AND c.detail = g.id)
             FROM issue_audit g WHERE g.issue_id = ?1 AND g.kind = ?2
             ORDER BY g.at DESC, g.rowid DESC LIMIT 1",
            params![
                issue_id,
                audit::KIND_ONE_SHOT_GRANTED,
                audit::KIND_ONE_SHOT_CONSUMED
            ],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()?;
    Ok(found
        .filter(|(_, _, _, consumed)| !consumed)
        .map(|(id, tier, fp, _)| (id, tier.as_deref().and_then(Tier::parse), fp)))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Admitted {
    /// 同一次调用里已认出、已消费过的放行，复用即可。
    Held(Pass),
    /// 库里最近一条、还没消费的放行；整次检查通过后由调用方用 [`consume`] 记消费。
    Fresh(Pass),
}

impl Admitted {
    pub fn into_pass(self) -> Pass {
        match self {
            Admitted::Held(pass) | Admitted::Fresh(pass) => pass,
        }
    }
}

/// 重校不通过（`reason`）的任务能否凭一次性放行做这一次 `tier` / `detail`。只读，不写库。
///
/// 只对外部交接任务、且只对「档位不够」类原因（[`ReasonCode::TierExceeded`]、
/// [`ReasonCode::InferredTooWeak`]）生效；授权已撤回、策略已变、改生产等一律不放行。先看同一次调用里已认出的
/// 放行 `held`（[`Pass::covers`]）；再看库里该任务最近一条放行：**任务 id、档位（相等）、指纹三项全中**
/// 才返回 [`Admitted::Fresh`]；任何一项不中都是 `None`。原文被截断过（[`is_truncated`]）时一律 `None`。
pub fn admits(
    conn: &Connection,
    issue_id: &str,
    tier: Tier,
    detail: &str,
    reason: ReasonCode,
    held: &[Pass],
) -> IssueResult<Option<Admitted>> {
    let tier_only = matches!(
        reason,
        ReasonCode::TierExceeded | ReasonCode::InferredTooWeak
    );
    if !tier_only || is_truncated(detail) || !is_external_handoff(conn, issue_id)? {
        return Ok(None);
    }
    let fp = fingerprint(detail);
    if let Some(pass) = held.iter().find(|p| p.covers(issue_id, tier, &fp)) {
        return Ok(Some(Admitted::Held(pass.clone())));
    }
    let Some((pass_id, granted_tier, granted_fp)) = latest_unconsumed(conn, issue_id)? else {
        return Ok(None);
    };
    if granted_tier != Some(tier) || granted_fp != fp {
        return Ok(None);
    }
    Ok(Some(Admitted::Fresh(Pass {
        issue_id: issue_id.to_owned(),
        pass_id,
        tier,
        fingerprint: fp,
    })))
}

/// 记下放行已用掉：追加一条消费审计（`detail` = 放行 id）。之后 [`admits`] 不再认它。
pub fn consume(conn: &Connection, pass: &Pass, now: i64) -> IssueResult<()> {
    audit::record(
        conn,
        &audit::Entry {
            issue_id: &pass.issue_id,
            kind: audit::KIND_ONE_SHOT_CONSUMED,
            mandate_id: None,
            tier: Some(pass.tier),
            allowed: true,
            reason: &pass.fingerprint,
            detail: &pass.pass_id,
        },
        now,
    )
}

/// 归属链上有没有外部交接任务留着档位 `tier`、指纹 `fp` 的未消费放行。只读。用于分档认不出、
/// 只有执行层能拦的推送（见 [`super::one_shot_shell`]）。
pub fn pending(
    conn: &Connection,
    chain: &[String],
    tier: Tier,
    fp: &str,
    now: i64,
) -> IssueResult<bool> {
    for row in super::rows::open_for_threads(conn, chain, now)? {
        let id = row.record.id;
        if !is_external_handoff(conn, &id)? {
            continue;
        }
        if let Some((_, Some(granted), granted_fp)) = latest_unconsumed(conn, &id)? {
            if granted == tier && granted_fp == fp {
                return Ok(true);
            }
        }
    }
    Ok(false)
}
