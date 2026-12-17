//! send / reply 的校验与限流，claim / settle 的租约。只依赖一个已打开的 `user.db` 连接，
//! 不碰窗口与事件（见 [`super::inbox`]），方便单测。

use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior};

use super::thread_target;
use super::types::{
    codes, PeerMessageView, WorkspaceRef, BODY_MAX_CHARS, CLAIM_LEASE_MS, HOP_LIMIT,
    MESSAGE_ID_PREFIX, RATE_LIMIT_PER_TARGET, RATE_WINDOW_MS, STATUS_QUEUED, TITLE_MAX_CHARS,
};
use crate::recall::thread_ref::ThreadCandidate;
use crate::storage::db::peer_message::{self as store, PeerMessageRow};

/// 业务错误：`code` 取 [`codes`]，`retryable` 只对限流为真。
///
/// `candidates` 只在 `create` 的目标项目解析失败时非空：模型据此改传确切的名称或 uuid。
/// `thread_candidates` 只在 `send` 的短码解析失败（歧义 / 找不到）时非空。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PeerError {
    pub code: &'static str,
    pub message: String,
    pub candidates: Vec<WorkspaceRef>,
    pub thread_candidates: Vec<ThreadCandidate>,
}

impl PeerError {
    pub(crate) fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            candidates: Vec::new(),
            thread_candidates: Vec::new(),
        }
    }

    pub(crate) fn with_thread_candidates(mut self, candidates: Vec<ThreadCandidate>) -> Self {
        self.thread_candidates = candidates;
        self
    }

    pub(crate) fn with_candidates(mut self, candidates: Vec<WorkspaceRef>) -> Self {
        self.candidates = candidates;
        self
    }

    pub fn retryable(&self) -> bool {
        self.code == codes::RATE_LIMITED
    }
}

fn db_err(error: rusqlite::Error) -> PeerError {
    PeerError::new(codes::STORE_FAILED, error.to_string())
}

/// 发送 / 回复成功的回执。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Sent {
    pub message_id: String,
    pub chain_id: String,
    pub to_thread_id: String,
    pub hop: u32,
    /// `send` 传的是短码、按前缀解析出完整 id 时，命中的那条对话；完整 id 为 `None`。
    pub resolved: Option<ThreadCandidate>,
}

pub(super) struct VisibleThread {
    pub(super) title: String,
    pub(super) workspace_uuid: Option<String>,
}

/// 只认用户能看到的对话：任务 / 子代理等隐藏对话不能被寻址，也不能作为发件方。
pub(super) fn visible_thread(
    conn: &Connection,
    thread_id: &str,
) -> Result<VisibleThread, PeerError> {
    conn.query_row(
        "SELECT title, workspace_uuid FROM thread WHERE id = ?1 AND is_hidden = 0",
        [thread_id],
        |row| {
            Ok(VisibleThread {
                title: row.get(0)?,
                workspace_uuid: row.get(1)?,
            })
        },
    )
    .optional()
    .map_err(db_err)?
    .ok_or_else(|| {
        PeerError::new(
            codes::THREAD_NOT_FOUND,
            format!("thread {thread_id} not found"),
        )
    })
}

fn check_body(body: &str) -> Result<String, PeerError> {
    let trimmed = body.trim();
    let chars = trimmed.chars().count();
    if chars == 0 || chars > BODY_MAX_CHARS {
        return Err(PeerError::new(
            codes::BODY_INVALID,
            format!("message must be 1..={BODY_MAX_CHARS} characters, got {chars}"),
        ));
    }
    Ok(trimmed.to_owned())
}

fn check_rate(conn: &Connection, to_thread_id: &str, now_ms: i64) -> Result<(), PeerError> {
    let recent =
        store::count_recent_to(conn, to_thread_id, now_ms - RATE_WINDOW_MS).map_err(db_err)?;
    if recent >= RATE_LIMIT_PER_TARGET {
        return Err(PeerError::new(
            codes::RATE_LIMITED,
            format!("{to_thread_id} already received {recent} messages in the last minute"),
        ));
    }
    Ok(())
}

struct Draft<'a> {
    chain_id: String,
    from_thread_id: &'a str,
    to_thread_id: String,
    in_reply_to: Option<String>,
    hop: u32,
    body: String,
}

fn insert(conn: &Connection, draft: Draft<'_>, now_ms: i64) -> Result<Sent, PeerError> {
    let from = visible_thread(conn, draft.from_thread_id)?;
    check_rate(conn, &draft.to_thread_id, now_ms)?;
    let id = format!("{MESSAGE_ID_PREFIX}{}", uuid::Uuid::new_v4().simple());
    store::insert(
        conn,
        &PeerMessageRow {
            id: id.clone(),
            chain_id: draft.chain_id.clone(),
            from_thread_id: draft.from_thread_id.to_owned(),
            from_title: from.title.chars().take(TITLE_MAX_CHARS).collect(),
            from_workspace_uuid: from.workspace_uuid,
            to_thread_id: draft.to_thread_id.clone(),
            in_reply_to: draft.in_reply_to,
            hop: draft.hop,
            body: draft.body,
            status: STATUS_QUEUED.to_owned(),
            claim_id: None,
            lease_until_ms: None,
            replied_at_ms: None,
            created_at_ms: now_ms,
        },
    )
    .map_err(db_err)?;
    Ok(Sent {
        message_id: id,
        chain_id: draft.chain_id,
        to_thread_id: draft.to_thread_id,
        hop: draft.hop,
        resolved: None,
    })
}

/// 开一条新链发给 `to_thread_id`。`to_thread_id` 可以是短码：在可见对话里按前缀唯一命中
/// 才发（见 [`thread_target`]），回执带上解析出的完整 id。
pub fn send(
    conn: &Connection,
    from_thread_id: &str,
    to_thread_id: &str,
    body: &str,
    now_ms: i64,
) -> Result<Sent, PeerError> {
    let to_thread_id = to_thread_id.trim();
    if to_thread_id == from_thread_id {
        return Err(PeerError::new(
            codes::SELF_TARGET,
            "cannot send a message to the current conversation",
        ));
    }
    let body = check_body(body)?;
    let resolution = thread_target::resolve(conn, to_thread_id)?;
    if resolution.thread_id == from_thread_id {
        return Err(PeerError::new(
            codes::SELF_TARGET,
            format!("{to_thread_id} resolves to the current conversation"),
        ));
    }
    visible_thread(conn, &resolution.thread_id)?;
    let mut sent = insert(
        conn,
        Draft {
            chain_id: format!("chain_{}", uuid::Uuid::new_v4().simple()),
            from_thread_id,
            to_thread_id: resolution.thread_id,
            in_reply_to: None,
            hop: 0,
            body,
        },
        now_ms,
    )?;
    sent.resolved = resolution.matched;
    Ok(sent)
}

/// 回复一条发给本对话的消息；目标取原消息的发件对话，每条消息只能回复一次。
pub fn reply(
    conn: &Connection,
    from_thread_id: &str,
    message_id: &str,
    body: &str,
    now_ms: i64,
) -> Result<Sent, PeerError> {
    let message_id = message_id.trim();
    let original = store::get(conn, message_id)
        .map_err(db_err)?
        .ok_or_else(|| {
            PeerError::new(
                codes::MESSAGE_NOT_FOUND,
                format!("message {message_id} not found"),
            )
        })?;
    if original.to_thread_id != from_thread_id {
        return Err(PeerError::new(
            codes::REPLY_NOT_RECIPIENT,
            "only the conversation that received the message can reply to it",
        ));
    }
    if original.replied_at_ms.is_some() {
        return Err(PeerError::new(
            codes::ALREADY_REPLIED,
            format!("{message_id} was already replied to"),
        ));
    }
    let hop = original.hop + 1;
    if hop > HOP_LIMIT {
        return Err(PeerError::new(
            codes::HOP_LIMIT,
            format!("this chain reached the {HOP_LIMIT}-hop limit; start a new one with send if still needed"),
        ));
    }
    let body = check_body(body)?;
    visible_thread(conn, &original.from_thread_id)?;
    // 标记与写入同一事务：回复没发出去（如被限流）就不算回复过，模型稍后还能再回。
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate).map_err(db_err)?;
    if !store::mark_replied(&tx, message_id, now_ms).map_err(db_err)? {
        return Err(PeerError::new(
            codes::ALREADY_REPLIED,
            format!("{message_id} was already replied to"),
        ));
    }
    let sent = insert(
        &tx,
        Draft {
            chain_id: original.chain_id,
            from_thread_id,
            to_thread_id: original.from_thread_id,
            in_reply_to: Some(original.id),
            hop,
            body,
        },
        now_ms,
    )?;
    tx.commit().map_err(db_err)?;
    Ok(sent)
}

pub fn view(row: &PeerMessageRow) -> PeerMessageView {
    PeerMessageView {
        id: row.id.clone(),
        chain_id: row.chain_id.clone(),
        from_thread_id: row.from_thread_id.clone(),
        from_title: row.from_title.clone(),
        from_workspace_uuid: row.from_workspace_uuid.clone(),
        to_thread_id: row.to_thread_id.clone(),
        in_reply_to: row.in_reply_to.clone(),
        hop: row.hop,
        body: row.body.clone(),
        created_at_ms: row.created_at_ms,
    }
}

/// 认领这条对话全部可认领的消息；没有时返回 `None`。
pub fn claim(
    conn: &Connection,
    to_thread_id: &str,
    now_ms: i64,
) -> Result<Option<(String, Vec<PeerMessageView>)>, PeerError> {
    // 两个窗口（或窗口与 headless 兜底）同时认领时只有一个拿得到。
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate).map_err(db_err)?;
    let rows = store::claimable(&tx, to_thread_id, now_ms).map_err(db_err)?;
    if rows.is_empty() {
        return Ok(None);
    }
    let claim_id = format!("pclaim_{}", uuid::Uuid::new_v4().simple());
    let ids: Vec<String> = rows.iter().map(|row| row.id.clone()).collect();
    store::lease(&tx, &ids, &claim_id, now_ms + CLAIM_LEASE_MS).map_err(db_err)?;
    tx.commit().map_err(db_err)?;
    Ok(Some((claim_id, rows.iter().map(view).collect())))
}

pub fn settle(
    conn: &Connection,
    to_thread_id: &str,
    claim_id: &str,
    delivered: bool,
    now_ms: i64,
) -> Result<usize, PeerError> {
    store::settle(conn, to_thread_id, claim_id, delivered, now_ms).map_err(db_err)
}

#[cfg(test)]
#[path = "service_tests.rs"]
mod tests;
