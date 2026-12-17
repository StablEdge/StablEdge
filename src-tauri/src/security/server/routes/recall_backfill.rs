//! `conversation search` 发现有线程还没进可见内容索引时，在后台分批补建（同一时刻只跑一份）。
//! 从 `recall.rs` 拆出，原样搬移，行为不变。

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};

use crate::recall::conversation;
use crate::storage::db::open_user_db;

const RECALL_BACKFILL_BATCH_SIZE: usize = 50;
static RECALL_BACKFILL_RUNNING: AtomicBool = AtomicBool::new(false);

pub(super) fn schedule_recall_backfill(user_root: PathBuf) {
    if RECALL_BACKFILL_RUNNING.swap(true, Ordering::AcqRel) {
        return;
    }
    tokio::spawn(async move {
        let result = tokio::task::spawn_blocking(move || -> Result<usize, String> {
            let conn = open_user_db(&user_root)
                .map_err(|error| format!("{}: {error}", conversation::RECALL_INDEX_UNAVAILABLE))?;
            let mut indexed = 0_usize;
            loop {
                let count = conversation::index_missing_batch(&conn, RECALL_BACKFILL_BATCH_SIZE)
                    .map_err(|error| {
                        format!("{}: {error}", conversation::RECALL_INDEX_UNAVAILABLE)
                    })?;
                indexed = indexed.saturating_add(count);
                if count < RECALL_BACKFILL_BATCH_SIZE {
                    return Ok(indexed);
                }
            }
        })
        .await;
        RECALL_BACKFILL_RUNNING.store(false, Ordering::Release);
        match result {
            Ok(Ok(indexed)) => {
                tracing::info!(
                    event = "recall_backfill_complete",
                    indexed,
                    "recall index backfill"
                );
            }
            Ok(Err(error)) => {
                tracing::warn!(event = "recall_backfill_failed", %error, "recall index backfill");
            }
            Err(error) => {
                tracing::warn!(event = "recall_backfill_join_failed", %error, "recall index backfill");
            }
        }
    });
}
