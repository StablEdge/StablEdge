//! 派给同事前的预登记 `issue_colleague_dispatch`（一条任务至多一行）。调 UB 之前先在本机记下这次
//! 派出的 `request_id`（同时是 UB 的 `Idempotency-Key`）和内容指纹，派出落库或撤回后删掉。
//!
//! 同一次派出（同一位同事、同样的内容）重试时沿用同一个 `request_id`，UB 按幂等键回放第一次的结果，
//! 不会给同事派出第二条。内容变了且上一次已知派出成功（`share_uuid` 有值）时，命令层先撤回那一条。

use super::constants::{TASK_REQUEST_ID_HEX32_PATTERN, TASK_REQUEST_ID_UUID_PATTERN};
use crate::collab_types::task_views::ShareTaskDefinition;
use crate::issues::codes::IssueResult;
use regex::Regex;
use rusqlite::{params, Connection, OptionalExtension};
use sha2::{Digest, Sha256};
use std::sync::LazyLock;

static HEX32_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(TASK_REQUEST_ID_HEX32_PATTERN).expect("valid hex32 regex"));
static UUID_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(TASK_REQUEST_ID_UUID_PATTERN).expect("valid uuid regex"));

/// 预登记的一行。`share_uuid` 只在「UB 已建成、本机没落上、撤回也没成」时有值。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pending {
    pub request_id: String,
    pub fingerprint: String,
    pub share_uuid: Option<String>,
}

/// 预登记的结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Reserved {
    /// 可以发了；`reused` 表示沿用了上一次没收尾的 `request_id`。
    Ready { request_id: String, reused: bool },
    /// 内容变了，而上一次派出的那条已在 UB 上：先撤回它再来。
    RevokeFirst { share_uuid: String },
}

/// 新的 `request_id`：32 位小写十六进制（UB 要求 32hex 或标准 UUID）。
pub fn fresh_request_id() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}

/// `request_id` 是否符合 UB 的格式（32 位十六进制或标准 UUID）。
pub fn is_valid_request_id(request_id: &str) -> bool {
    HEX32_RE.is_match(request_id) || UUID_RE.is_match(request_id)
}

/// 派出内容的指纹：接收人 + 任务定义。指纹相同才沿用旧的 `request_id`（UB 同键不同内容会拒）。
pub fn fingerprint(colleague: &str, definition: &ShareTaskDefinition) -> String {
    let body = serde_json::to_string(&(colleague, definition)).unwrap_or_default();
    format!("{:x}", Sha256::digest(body.as_bytes()))
}

pub fn get(conn: &Connection, issue_id: &str) -> IssueResult<Option<Pending>> {
    Ok(conn
        .query_row(
            "SELECT request_id, fingerprint, share_uuid FROM issue_colleague_dispatch
             WHERE issue_id = ?1",
            [issue_id],
            |row| {
                Ok(Pending {
                    request_id: row.get(0)?,
                    fingerprint: row.get(1)?,
                    share_uuid: row.get(2)?,
                })
            },
        )
        .optional()?)
}

fn put(
    conn: &Connection,
    issue_id: &str,
    request_id: &str,
    fingerprint: &str,
    now: i64,
) -> IssueResult<()> {
    conn.execute(
        "INSERT INTO issue_colleague_dispatch (issue_id, request_id, fingerprint, share_uuid,
             created_at)
         VALUES (?1, ?2, ?3, NULL, ?4)
         ON CONFLICT(issue_id) DO UPDATE SET request_id = excluded.request_id,
             fingerprint = excluded.fingerprint, share_uuid = NULL,
             created_at = excluded.created_at",
        params![issue_id, request_id, fingerprint, now],
    )?;
    Ok(())
}

/// 预登记。没有旧行：记下 `fresh`；指纹相同且旧 `request_id` 格式合法：沿用；指纹不同（或旧 id
/// 是旧版 `req_` 前缀这类 UB 必拒的格式）：旧派出已知在 UB 上时要求先撤回，否则换成 `fresh`。
pub fn reserve(
    conn: &Connection,
    issue_id: &str,
    fingerprint: &str,
    fresh: &str,
    now: i64,
) -> IssueResult<Reserved> {
    match get(conn, issue_id)? {
        Some(old) if old.fingerprint == fingerprint && is_valid_request_id(&old.request_id) => {
            Ok(Reserved::Ready {
                request_id: old.request_id,
                reused: true,
            })
        }
        Some(Pending {
            share_uuid: Some(share_uuid),
            ..
        }) => Ok(Reserved::RevokeFirst { share_uuid }),
        _ => {
            put(conn, issue_id, fresh, fingerprint, now)?;
            Ok(Reserved::Ready {
                request_id: fresh.to_owned(),
                reused: false,
            })
        }
    }
}

/// UB 已建成但本机没落上：记下 share_uuid，内容变了再派时据此先撤回。
pub fn mark_created(conn: &Connection, issue_id: &str, share_uuid: &str) -> IssueResult<()> {
    conn.execute(
        "UPDATE issue_colleague_dispatch SET share_uuid = ?1 WHERE issue_id = ?2",
        params![share_uuid, issue_id],
    )?;
    Ok(())
}

/// 派出落库或撤回后删掉预登记。
pub fn clear(conn: &Connection, issue_id: &str) -> IssueResult<()> {
    conn.execute(
        "DELETE FROM issue_colleague_dispatch WHERE issue_id = ?1",
        [issue_id],
    )?;
    Ok(())
}

#[cfg(test)]
#[path = "dispatch_store_tests.rs"]
mod tests;
