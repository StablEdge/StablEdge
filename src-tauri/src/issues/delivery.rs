//! 投递队列：宿主把要发给执行会话的话排进 `issue_delivery`（seq 自增），前端认领后以
//! **普通用户消息**发出，送达后结算。`issue.delivered_seq` 是已读水位，水位以下的不再投。
//!
//! 这条路径只允许 actor = 本人：普通用户消息在模型眼里就是本人说的话，外部来源（41-3）
//! 必须走别的通道。[`enqueue`] 用 [`Actor`] 断言挡住非本人来源。唯一的例外是 Agent 新建、本人在待接入
//! 里点过「接入」的任务（Q98，见 `intake::agent_accept::may_deliver`）：本人已经确认过，
//! 前缀标明「来源=Agent 建议、本人接入」。Q175-D5 起，外部来源里本人点「接入」并交给 Agent 的任务同样放行
//! （`intake::external_accept::may_deliver_external`，只做到本地），前缀标明「来源=外部消息、本人接入」。
//!
//! 失败退避用常量表，连续失败到 [`DELIVERY_MAX_ATTEMPTS`] 次标为 failed，任务显示「投递失败」。

use super::codes::{
    IssueError, IssueResult, ISSUE_ACTOR_NOT_SELF, ISSUE_CLAIM_STALE, ISSUE_STOPPED,
};
use super::constants::{
    DELIVERY_BACKOFF_MS, DELIVERY_CLAIM_LEASE_MS, DELIVERY_MAX_ATTEMPTS, DELIVERY_PREFIX_CLOSE,
    DELIVERY_PREFIX_OPEN, DELIVERY_PREFIX_ORIGIN, DELIVERY_PREFIX_ORIGIN_AGENT,
    DELIVERY_PREFIX_ORIGIN_EXTERNAL,
};
use super::intake::agent_accept::may_deliver;
use super::intake::handoff_rules::is_handoff_issue_source;
use super::mandate::Actor;
use super::model::{DeliveryKind, IssueDeliveryClaim, IssueSource};
use super::rows::{STATE_CLAIMED, STATE_DELIVERED, STATE_DROPPED, STATE_FAILED, STATE_PENDING};
use super::store::{new_id, parse_enum};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};

/// 结构化前缀：带任务 id 与种类，说明来源（本人派发，或 Agent 建议、本人接入）。
pub fn prefix(issue_id: &str, kind: DeliveryKind, source: &str) -> String {
    let origin = if source == IssueSource::Agent.as_str() {
        DELIVERY_PREFIX_ORIGIN_AGENT
    } else if is_handoff_issue_source(source) {
        DELIVERY_PREFIX_ORIGIN_EXTERNAL
    } else {
        DELIVERY_PREFIX_ORIGIN
    };
    format!(
        "{DELIVERY_PREFIX_OPEN} issue={issue_id} kind={} {origin}{DELIVERY_PREFIX_CLOSE}",
        kind.as_str()
    )
}

fn backoff_ms(attempts: i64) -> i64 {
    let index = usize::try_from(attempts.saturating_sub(1)).unwrap_or(0);
    DELIVERY_BACKOFF_MS
        .get(index)
        .or(DELIVERY_BACKOFF_MS.last())
        .copied()
        .unwrap_or(0)
}

/// 排一条投递。`actor` 必须是本人（或本人接入过的 Agent 待办的发起 Agent）；
/// 任务已停止时拒绝（被停止的任务不能被消息唤醒）。
pub fn enqueue(
    conn: &Connection,
    actor: &Actor,
    issue_id: &str,
    thread_id: &str,
    kind: DeliveryKind,
    body: &str,
    now: i64,
) -> IssueResult<i64> {
    if !may_deliver(conn, actor, issue_id)? {
        return Err(IssueError::new(
            ISSUE_ACTOR_NOT_SELF,
            "只有本人派发的任务能以普通用户消息投递",
        ));
    }
    let stopped: bool = conn.query_row(
        "SELECT stopped FROM issue WHERE id = ?1",
        [issue_id],
        |row| row.get(0),
    )?;
    if stopped {
        return Err(IssueError::new(ISSUE_STOPPED, "任务已停止，不能再投递"));
    }
    conn.execute(
        "INSERT INTO issue_delivery (issue_id, thread_id, kind, body, state, next_attempt_at,
             created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
        params![issue_id, thread_id, kind.as_str(), body, STATE_PENDING, now],
    )?;
    Ok(conn.last_insert_rowid())
}

/// 没有可认领的投递。`retry_at` 是最早什么时候再来。
pub fn empty_claim(retry_at: Option<i64>) -> IssueDeliveryClaim {
    IssueDeliveryClaim {
        retry_at,
        ..IssueDeliveryClaim::default()
    }
}

/// 队头一条投递与它所属任务的水位。
struct Head {
    seq: i64,
    issue_id: String,
    kind: String,
    body: String,
    state: String,
    next_at: i64,
    claim_until: Option<i64>,
    watermark: i64,
    source: String,
}

/// 认领这条对话最早的一条可投递消息。水位以下的直接记为已送达；排在最前的还在退避时
/// 返回空认领并带上 `retry_at`，保证同一对话按 seq 顺序投。
pub fn claim(conn: &mut Connection, thread_id: &str, now: i64) -> IssueResult<IssueDeliveryClaim> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let mut empty = empty_claim(None);
    loop {
        let head: Option<Head> = tx
            .query_row(
                "SELECT d.seq, d.issue_id, d.kind, d.body, d.state, d.next_attempt_at,
                        d.claim_until,
                        CASE WHEN d.thread_id = i.assignee_thread_id THEN i.delivered_seq
                             ELSE 0 END,
                        i.source
                 FROM issue_delivery d JOIN issue i ON i.id = d.issue_id
                 WHERE d.thread_id = ?1 AND d.state IN (?2, ?3)
                 ORDER BY d.seq LIMIT 1",
                params![thread_id, STATE_PENDING, STATE_CLAIMED],
                |row| {
                    Ok(Head {
                        seq: row.get(0)?,
                        issue_id: row.get(1)?,
                        kind: row.get(2)?,
                        body: row.get(3)?,
                        state: row.get(4)?,
                        next_at: row.get(5)?,
                        claim_until: row.get(6)?,
                        watermark: row.get(7)?,
                        source: row.get(8)?,
                    })
                },
            )
            .optional()?;
        let Some(Head {
            seq,
            issue_id,
            kind,
            body,
            state,
            next_at,
            claim_until,
            watermark,
            source,
        }) = head
        else {
            break;
        };
        if seq <= watermark {
            tx.execute(
                "UPDATE issue_delivery SET state = ?1, claim_id = NULL WHERE seq = ?2",
                params![STATE_DELIVERED, seq],
            )?;
            continue;
        }
        if state == STATE_CLAIMED && claim_until.is_some_and(|until| until > now) {
            empty.retry_at = claim_until;
            break;
        }
        if next_at > now {
            empty.retry_at = Some(next_at);
            break;
        }
        let kind = parse_enum(&kind, 2, DeliveryKind::parse)?;
        let claim_id = new_id();
        tx.execute(
            "UPDATE issue_delivery SET state = ?1, claim_id = ?2, claim_until = ?3 WHERE seq = ?4",
            params![STATE_CLAIMED, claim_id, now + DELIVERY_CLAIM_LEASE_MS, seq],
        )?;
        tx.commit()?;
        return Ok(IssueDeliveryClaim {
            claim_id: Some(claim_id),
            seq,
            content: format!("{}\n{body}", prefix(&issue_id, kind, &source)),
            issue_id,
            kind: Some(kind),
            ..IssueDeliveryClaim::default()
        });
    }
    tx.commit()?;
    Ok(empty)
}

/// 结算认领。送达时推进水位；失败时退避或标为投递失败。返回任务 id。
pub fn settle(
    conn: &mut Connection,
    claim_id: &str,
    delivered: bool,
    now: i64,
) -> IssueResult<String> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let row: Option<(i64, String, i64, String, String)> = tx
        .query_row(
            "SELECT seq, issue_id, attempts, kind, thread_id FROM issue_delivery
             WHERE claim_id = ?1 AND state = ?2",
            params![claim_id, STATE_CLAIMED],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            },
        )
        .optional()?;
    let Some((seq, issue_id, attempts, kind, thread_id)) = row else {
        return Err(IssueError::new(ISSUE_CLAIM_STALE, "认领已失效"));
    };
    if delivered {
        tx.execute(
            "UPDATE issue_delivery SET state = ?1, claim_id = NULL, claim_until = NULL
             WHERE seq = ?2",
            params![STATE_DELIVERED, seq],
        )?;
        // 水位只管发给执行会话的那一路；发给验收会话的请求不推水位、不改执行进展。
        let starts_work = kind != DeliveryKind::ReviewRequest.as_str();
        tx.execute(
            "UPDATE issue SET
                 delivered_seq = CASE WHEN assignee_thread_id = ?5
                                      THEN MAX(delivered_seq, ?1) ELSE delivered_seq END,
                 host_restarted = CASE WHEN assignee_thread_id = ?5 THEN 0
                                       ELSE host_restarted END,
                 activity = CASE WHEN ?3 AND activity IN ('queued', 'idle') THEN 'running'
                                 ELSE activity END,
                 activity_at = CASE WHEN ?3 THEN ?2 ELSE activity_at END,
                 updated_at = ?2
             WHERE id = ?4",
            params![seq, now, starts_work, issue_id, thread_id],
        )?;
    } else {
        let attempts = attempts + 1;
        let state = if attempts >= DELIVERY_MAX_ATTEMPTS {
            STATE_FAILED
        } else {
            STATE_PENDING
        };
        tx.execute(
            "UPDATE issue_delivery SET state = ?1, attempts = ?2, next_attempt_at = ?3,
                 claim_id = NULL, claim_until = NULL
             WHERE seq = ?4",
            params![state, attempts, now + backoff_ms(attempts), seq],
        )?;
    }
    tx.commit()?;
    Ok(issue_id)
}

/// 有待投递消息的对话（含退避中的），前端启动与忙转闲时补投。
pub fn pending_threads(conn: &Connection) -> IssueResult<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT DISTINCT thread_id FROM issue_delivery WHERE state IN (?1, ?2) ORDER BY thread_id",
    )?;
    let rows = stmt.query_map(params![STATE_PENDING, STATE_CLAIMED], |row| row.get(0))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// 本人点「重试投递」：失败的投递回到待投，从头计次。返回涉及的对话。
pub fn retry_failed(conn: &Connection, issue_id: &str, now: i64) -> IssueResult<Vec<String>> {
    let threads = threads_in_state(conn, issue_id, STATE_FAILED)?;
    conn.execute(
        "UPDATE issue_delivery SET state = ?1, attempts = 0, next_attempt_at = ?2
         WHERE issue_id = ?3 AND state = ?4",
        params![STATE_PENDING, now, issue_id, STATE_FAILED],
    )?;
    Ok(threads)
}

fn threads_in_state(conn: &Connection, issue_id: &str, state: &str) -> IssueResult<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT DISTINCT thread_id FROM issue_delivery WHERE issue_id = ?1 AND state = ?2",
    )?;
    let rows = stmt.query_map(params![issue_id, state], |row| row.get(0))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// 任务结束 / 停止后，还没送出去的投递作废。
pub fn drop_unsent(conn: &Connection, issue_id: &str) -> IssueResult<()> {
    conn.execute(
        "UPDATE issue_delivery SET state = ?1, claim_id = NULL, claim_until = NULL
         WHERE issue_id = ?2 AND state IN (?3, ?4, ?5)",
        params![
            STATE_DROPPED,
            issue_id,
            STATE_PENDING,
            STATE_CLAIMED,
            STATE_FAILED
        ],
    )?;
    Ok(())
}

/// 对话被删除：发往它的投递作废。
pub fn drop_for_thread(conn: &Connection, thread_id: &str) -> IssueResult<()> {
    conn.execute(
        "UPDATE issue_delivery SET state = ?1, claim_id = NULL, claim_until = NULL
         WHERE thread_id = ?2 AND state IN (?3, ?4, ?5)",
        params![
            STATE_DROPPED,
            thread_id,
            STATE_PENDING,
            STATE_CLAIMED,
            STATE_FAILED
        ],
    )?;
    Ok(())
}

/// 宿主重启：上一个进程的认领都已作废，立即放回待投（不等租约过期，也不计失败）。
pub fn release_stale_claims(conn: &Connection) -> IssueResult<()> {
    conn.execute(
        "UPDATE issue_delivery SET state = ?1, claim_id = NULL, claim_until = NULL
         WHERE state = ?2",
        params![STATE_PENDING, STATE_CLAIMED],
    )?;
    Ok(())
}
