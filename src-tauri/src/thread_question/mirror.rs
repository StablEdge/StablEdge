//! 对话卡片只读镜像的入口：`/secure/question/card_mirror` 路由与后台写入器（方案 §5.3–§5.4）。
//!
//! * 路由只校验 token 与取值，把事件 `try_send` 进写入器的队列（容量 [`MIRROR_QUEUE_CAP`]）后立刻
//!   返回 `{ok:true, queued}`；队列满时 `queued:false`、记 warn。弹卡路径上没有任何等库的 await。
//! * 写入器是进程内唯一的 tokio task，第一次入队时懒启动：攒满 [`MIRROR_BATCH_MAX`] 条或等
//!   [`MIRROR_BATCH_WINDOW_MS`] 后进 `spawn_blocking`，用自己打开的连接（busy 只等
//!   [`MIRROR_BUSY_TIMEOUT_MS`]）一批一个 IMMEDIATE 事务；BUSY / IO 按 [`MIRROR_RETRY_BACKOFF_MS`]
//!   退避重试，仍失败就丢掉本批、记 error。只拿账号写锁的读锁（防止写进刚切走的账号的库），**不拿**
//!   对话索引锁：与删除对话的竞态由 `scope::placement` 在同一事务里复查对话是否还在兜住。
//! * 每条事件带上入队时的账号根目录；落库前根目录已变（账号切换）的事件直接丢弃。
//! * 轮结束清扫（[`sweep_turn_end`]）与事件进同一条队列，排在本轮结算之后；启动清扫在本进程第一次
//!   打开 user.db 时做（`mirror_apply::sweep_on_first_open`），先于任何镜像写入。

use std::path::PathBuf;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use axum::{extract::State, http::HeaderMap, Json};
use serde_json::{json, Value};
use tokio::sync::{mpsc, RwLock};

use super::codes;
use super::constants::{
    MIRROR_BATCH_MAX, MIRROR_BATCH_WINDOW_MS, MIRROR_BUSY_TIMEOUT_MS, MIRROR_QUEUE_CAP,
    MIRROR_RETRY_BACKOFF_MS,
};
use super::mirror_apply::{self, CardMirrorEvent, MirrorJob};
use super::routes::{error_json, require_sidecar_token, QuestionHttpError};
use super::service;
use super::types::QuestionError;
use crate::security::server::SecurityState;
use crate::state::AccountScope;
use crate::storage::db::open_user_db;

/// 写入器需要的账号作用域：拿它的根目录与写锁（不持有 SecurityState 本身）。
#[derive(Clone)]
struct ScopeHandle {
    account_scope: Arc<AccountScope>,
    write_lock: Arc<RwLock<()>>,
}

impl ScopeHandle {
    fn of(state: &SecurityState) -> Self {
        Self {
            account_scope: state.account_scope.clone(),
            write_lock: state.account_scope_write_lock.clone(),
        }
    }
}

/// 队列里的一项：事件带入队时的根目录与作用域；清扫任务沿用写入器最近见过的作用域。
struct Queued {
    root: Option<PathBuf>,
    scope: Option<ScopeHandle>,
    job: MirrorJob,
}

static WRITER: OnceLock<mpsc::Sender<Queued>> = OnceLock::new();

fn writer() -> &'static mpsc::Sender<Queued> {
    WRITER.get_or_init(|| {
        let (sender, receiver) = mpsc::channel(MIRROR_QUEUE_CAP);
        crate::runtime::spawn_background(run(receiver));
        sender
    })
}

fn enqueue(queued: Queued) -> bool {
    match writer().try_send(queued) {
        Ok(()) => true,
        Err(error) => {
            tracing::warn!(%error, "card mirror queue full or closed; mirror dropped");
            false
        }
    }
}

/// `POST /secure/question/card_mirror`：入队即返回，不碰库。
pub(crate) async fn card_mirror(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(event): Json<CardMirrorEvent>,
) -> Result<Json<Value>, QuestionHttpError> {
    require_sidecar_token(&state, &headers)?;
    if let Err(error) = event.validate() {
        return Ok(Json(error_json(&error)));
    }
    let scope = ScopeHandle::of(&state);
    let queued = enqueue(Queued {
        root: Some(scope.account_scope.user_root()),
        scope: Some(scope),
        job: MirrorJob::Event(Box::new(event)),
    });
    Ok(Json(json!({ "ok": true, "queued": queued })))
}

/// 轮结束清扫（`TurnEndNotice::fire` 调）：只投递任务。写入器还没启动说明本进程没写过镜像，
/// 上个进程的遗留已由启动清扫收掉，什么也不做。
pub(crate) fn sweep_turn_end(thread_id: &str) {
    if WRITER.get().is_none() || thread_id.trim().is_empty() {
        return;
    }
    enqueue(Queued {
        root: None,
        scope: None,
        job: MirrorJob::SweepTurnEnd(thread_id.to_owned()),
    });
}

async fn run(mut receiver: mpsc::Receiver<Queued>) {
    let mut bound: Option<ScopeHandle> = None;
    while let Some(first) = receiver.recv().await {
        let mut batch = vec![first];
        let deadline = tokio::time::Instant::now() + Duration::from_millis(MIRROR_BATCH_WINDOW_MS);
        while batch.len() < MIRROR_BATCH_MAX {
            match tokio::time::timeout_at(deadline, receiver.recv()).await {
                Ok(Some(next)) => batch.push(next),
                _ => break,
            }
        }
        if let Some(scope) = batch.iter().rev().find_map(|queued| queued.scope.clone()) {
            bound = Some(scope);
        }
        if let Some(scope) = bound.as_ref() {
            flush(scope, batch).await;
        }
    }
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// 落一批：每次尝试都重新拿读锁、复查根目录；可重试的失败按退避表重来，用尽后丢弃本批。
async fn flush(scope: &ScopeHandle, batch: Vec<Queued>) {
    let mut attempts = MIRROR_RETRY_BACKOFF_MS.into_iter();
    loop {
        let guard = scope.write_lock.read().await;
        let root = scope.account_scope.user_root();
        let jobs: Vec<MirrorJob> = batch
            .iter()
            .filter(|queued| queued.root.as_ref().is_none_or(|known| *known == root))
            .map(|queued| queued.job.clone())
            .collect();
        if jobs.is_empty() {
            return;
        }
        let result = tokio::task::spawn_blocking(move || -> Result<_, QuestionError> {
            let conn = open_user_db(&root)?;
            conn.busy_timeout(Duration::from_millis(MIRROR_BUSY_TIMEOUT_MS))?;
            mirror_apply::apply(&conn, &jobs, now_ms())
        })
        .await;
        drop(guard);
        let error = match result {
            Ok(Ok(changed)) => {
                service::notify(&changed, &[]);
                return;
            }
            Ok(Err(error)) => error,
            Err(error) => QuestionError::new(codes::QUESTION_STORE_FAILED, error.to_string()),
        };
        match attempts.next() {
            Some(backoff) if error.retryable() => {
                tracing::warn!(error = %error.message, "card mirror batch failed; retrying");
                tokio::time::sleep(Duration::from_millis(backoff)).await;
            }
            _ => {
                tracing::error!(code = error.code, error = %error.message, jobs = batch.len(), "card mirror batch dropped");
                return;
            }
        }
    }
}
