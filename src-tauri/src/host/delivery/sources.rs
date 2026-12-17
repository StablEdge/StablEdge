//! 两轮之间的三类投递：跨对话来信（peer）、任务投递（issue）、问题表回答回传（question，见
//! [`super::question`]）。口径照前端的投递器（`peerInboxDeliverer.ts`、`issueDeliverer`）：
//! 认领 → 起一轮（用户段落库）→ 立刻结算；没起成就释放，消息不会丢。
//!
//! 这里还放投递环共用的两个库帮手：[`on_user_db`]（只读或服务自己管事务的写）与
//! [`on_user_db_guarded`]（同命令的 `write`：账号写锁 + 对话索引锁，与删除对话互斥）。

use rusqlite::Connection;
use serde_json::json;

use super::claimer::Lease;
use super::turn::{begin, Begun, Flow};
use crate::commands::agent::request::SystemOrigin;
use crate::issues::delivery as issue_delivery;
use crate::tui_bridge::{DeliverySource, DeliverySpec};

pub(super) const LOG_TARGET: &str = "stabledge::host_delivery";
/// 来信展示正文的分隔（同前端 `PEER_BODY_SEPARATOR`）。
const PEER_BODY_SEPARATOR: &str = "\n\n---\n\n";
const ORIGIN_PEER_MESSAGE: &str = "peer_message";

pub(super) fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// 在阻塞线程里开 `user.db` 跑一段；出错记 warn 返回 `None`。
pub(super) async fn on_user_db<T: Send + 'static>(
    what: &'static str,
    job: impl FnOnce(&Connection) -> Result<T, String> + Send + 'static,
) -> Option<T> {
    let root = crate::host::app_state().user_root();
    let result = tokio::task::spawn_blocking(move || {
        let conn = crate::storage::db::open_user_db(&root).map_err(|error| error.to_string())?;
        job(&conn)
    })
    .await
    .map_err(|error| error.to_string())
    .and_then(|result| result);
    match result {
        Ok(value) => Some(value),
        Err(error) => {
            tracing::warn!(target: LOG_TARGET, what, %error, "host delivery store step failed");
            None
        }
    }
}

/// 同 [`on_user_db`]，外面先持账号写锁与对话索引锁（定时、问题表的写命令都这样）。
pub(super) async fn on_user_db_guarded<T: Send + 'static>(
    what: &'static str,
    job: impl FnOnce(&Connection) -> Result<T, String> + Send + 'static,
) -> Option<T> {
    let state = crate::host::app_state();
    let token = state.issue_account_scope_token()?;
    let _scope = match crate::commands::scope_guard::account_write_guard(state, &token, what).await
    {
        Ok(guard) => guard,
        Err(error) => {
            tracing::warn!(target: LOG_TARGET, what, code = %error.code, "host delivery scope rejected");
            return None;
        }
    };
    let _index = state.conversations_index_lock.lock().await;
    on_user_db(what, job).await
}

/// 业务错误统一成一行字（各模块的错误都有 `code` / `message`）。
macro_rules! described {
    () => {
        |error| format!("{}: {}", error.code, error.message)
    };
}
pub(super) use described;

/// 跨对话来信：有就认领、起一轮，起成后结算送达；没起成释放（宿主会再广播一次）。
pub(super) async fn peer(lease: &Lease) -> Flow {
    let thread = lease.thread_id().to_owned();
    let now = now_ms();
    let claimed = on_user_db("peer_inbox_claim", move |conn| {
        crate::peer::inbox::claim(conn, &thread, now).map_err(described!())
    })
    .await
    .flatten();
    let Some(claim) = claimed.filter(|claim| !claim.messages.is_empty()) else {
        return Flow::Nothing;
    };
    let bodies: Vec<&str> = claim.messages.iter().map(|m| m.body.as_str()).collect();
    let metadata = json!({
        "systemOrigin": ORIGIN_PEER_MESSAGE,
        "peerMessages": claim.messages,
        "modelContent": claim.content,
    });
    let spec = DeliverySpec {
        thread_id: claim.thread_id.clone(),
        source: DeliverySource::Peer,
        run_id: None,
        text: claim.content.clone(),
        display: bodies.join(PEER_BODY_SEPARATOR),
        metadata: Some(metadata),
        configure: Box::new(|request| request.system_origin = Some(SystemOrigin::PeerMessage)),
    };
    let begun = begin(lease, spec).await;
    let delivered = matches!(begun, Begun::Started(_));
    let (thread, claim_id) = (claim.thread_id, claim.claim_id);
    let root = crate::host::app_state().user_root();
    let settle = move || crate::peer::inbox::settle(&root, &thread, &claim_id, delivered, now_ms());
    match tokio::task::spawn_blocking(settle).await {
        Ok(Ok(_)) => {}
        Ok(Err(error)) => {
            tracing::warn!(target: LOG_TARGET, code = %error.code, "peer settle failed")
        }
        Err(error) => tracing::warn!(target: LOG_TARGET, %error, "peer settle panicked"),
    }
    begun.into_flow()
}

/// 在阻塞线程里开 `issues.db` 跑一段（同 `commands::issue_store::with_store`）。
async fn on_issue_db<T: Send + 'static>(
    what: &'static str,
    job: impl FnOnce(&mut Connection) -> Result<T, String> + Send + 'static,
) -> Option<T> {
    let root = crate::host::app_state().user_root();
    let result = tokio::task::spawn_blocking(move || {
        let mut conn = crate::issues::service::open(&root)?;
        job(&mut conn)
    })
    .await
    .map_err(|error| error.to_string())
    .and_then(|result| result);
    result
        .map_err(
            |error| tracing::warn!(target: LOG_TARGET, what, %error, "issue store step failed"),
        )
        .ok()
}

/// 任务投递：普通用户段（不带 `systemOrigin`），正文用宿主给的；在退避中的到点再来。
pub(super) async fn issue(lease: &Lease) -> Flow {
    let thread = lease.thread_id().to_owned();
    let claim = on_issue_db("issue_delivery_claim", move |conn| {
        issue_delivery::claim(conn, &thread, crate::issues::store::now_ms()).map_err(described!())
    })
    .await;
    let Some(claim) = claim else {
        return Flow::Nothing;
    };
    let Some(claim_id) = claim.claim_id.clone() else {
        if let Some(retry_at) = claim.retry_at {
            super::kick_thread_at(lease.thread_id(), retry_at);
        }
        return Flow::Nothing;
    };
    // 同命令：Agent 开工或续跑时重新拉一次同事关系（定默认的运行命令、联网许可）。
    crate::commands::team_colleague::refresh_for_claim(crate::host::app_state(), &claim).await;
    let spec = DeliverySpec {
        thread_id: lease.thread_id().to_owned(),
        source: DeliverySource::Issue,
        run_id: None,
        text: claim.content.clone(),
        display: claim.content.clone(),
        metadata: None,
        configure: Box::new(|_| {}),
    };
    let begun = begin(lease, spec).await;
    let delivered = matches!(begun, Begun::Started(_));
    let settled = on_issue_db("issue_delivery_settle", move |conn| {
        let now = crate::issues::store::now_ms();
        issue_delivery::settle(conn, &claim_id, delivered, now).map_err(described!())
    })
    .await;
    if let Some(issue_id) = settled {
        crate::issues::events::changed(&issue_id);
    }
    begun.into_flow()
}

/// 补查用：有排队来信或任务投递的对话。
pub(super) async fn pending_threads() -> Vec<String> {
    let mut threads = on_user_db("peer_queued_threads", |conn| {
        crate::storage::db::peer_message::queued_threads(conn).map_err(|error| error.to_string())
    })
    .await
    .unwrap_or_default();
    let issues = on_issue_db("issue_pending_threads", |conn| {
        issue_delivery::pending_threads(conn).map_err(described!())
    })
    .await
    .unwrap_or_default();
    threads.extend(issues);
    threads
}
