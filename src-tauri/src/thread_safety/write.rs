//! 对话档的唯一写入入口（docs/mode/手机安全档契约.md §7.2、§10.1）。
//!
//! 全局默认的写入在 [`super::global`]，持同一把 [`super::WRITE_LOCK`]，revision 共用一个计数器。
use crate::state::AppState;

use super::{
    broadcast, expiry, store, with_cache, with_cache_mut, Initiator, Level, Reason, Row, Source,
    StateView, ThreadSafetyChangedPayload, PHONE_RELAX_TTL_MS, WRITE_LOCK,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum WriteOp {
    Set(Level),
    /// 到期：锁内再确认一次仍是已到期的手机放宽才删（防止与刚发生的改档竞争）。
    Expire,
    /// 分叉：只复制来源 `source="desktop"` 的行（§7.13）。
    Inherit {
        from: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct MobileOrigin {
    pub device_id: String,
    pub device_name: String,
}

pub(crate) struct WriteRequest {
    pub thread_id: String,
    pub op: WriteOp,
    pub initiator: Initiator,
    pub reason: Reason,
    /// `initiator=Mobile` 时必有。
    pub mobile: Option<MobileOrigin>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum WriteError {
    Storage(String),
    /// PUT sidecar 失败或超时（全局写入）。
    Global(String),
}

/// §10.1：按当前行与全局默认算出新行。`None` 表示没有行（跟随全局）。
pub(crate) fn next_row(
    op: &WriteOp,
    initiator: Initiator,
    current: Option<&Row>,
    from: Option<&Row>,
    global: Level,
    mobile: Option<&MobileOrigin>,
    now: i64,
) -> Option<Row> {
    let desktop = |level: Level| Row {
        level,
        source: Source::Desktop,
        expires_at: None,
        device_id: None,
        device_name: None,
        updated_at: now,
    };
    match op {
        WriteOp::Expire => match current {
            Some(row)
                if row.source == Source::Mobile && row.expires_at.is_some_and(|t| t <= now) =>
            {
                None
            }
            other => other.cloned(),
        },
        WriteOp::Inherit { .. } => match from {
            Some(row) if row.source == Source::Desktop => Some(desktop(row.level)),
            _ => None,
        },
        WriteOp::Set(level) if initiator == Initiator::Mobile => {
            let effective = current.map_or(global, |row| row.level);
            match level {
                // 当前生效已是自动放行（不论来源）：无变化，不延长有效期。
                Level::AutoAllow if effective == Level::AutoAllow => current.cloned(),
                Level::AutoAllow => Some(Row {
                    level: Level::AutoAllow,
                    source: Source::Mobile,
                    expires_at: Some(now + PHONE_RELAX_TTL_MS),
                    device_id: mobile.map(|m| m.device_id.clone()),
                    device_name: mobile.map(|m| m.device_name.clone()),
                    updated_at: now,
                }),
                Level::Confirm if global == Level::Confirm => None,
                Level::Confirm => Some(desktop(Level::Confirm)),
            }
        }
        // 桌面（及其它）设置：与全局相同即删行；不同写 desktop，并清掉手机放宽的有效期。
        WriteOp::Set(level) if *level == global => None,
        WriteOp::Set(level) => Some(desktop(*level)),
    }
}

fn same(a: Option<&Row>, b: Option<&Row>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(a), Some(b)) => a.same_state(b),
        _ => false,
    }
}

pub(crate) fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

pub(crate) async fn write(
    state: &AppState,
    request: WriteRequest,
) -> Result<StateView, WriteError> {
    let _guard = WRITE_LOCK.lock().await;
    let result = write_locked(state, &request);
    drop(_guard);
    expiry::reschedule();
    result
}

/// 已持有 [`WRITE_LOCK`] 时调用（到期扫描一次清多行）。
pub(crate) fn write_locked(
    state: &AppState,
    request: &WriteRequest,
) -> Result<StateView, WriteError> {
    let thread_id = request.thread_id.as_str();
    let source_id = match &request.op {
        WriteOp::Inherit { from } => Some(from.as_str()),
        _ => None,
    };
    let (current, from, global) = with_cache(state, |cache| {
        (
            cache.rows.get(thread_id).cloned(),
            source_id.and_then(|id| cache.rows.get(id).cloned()),
            cache.global(),
        )
    });
    let next = next_row(
        &request.op,
        request.initiator,
        current.as_ref(),
        from.as_ref(),
        global,
        request.mobile.as_ref(),
        now_ms(),
    );
    if same(current.as_ref(), next.as_ref()) {
        return Ok(with_cache(state, |cache| cache.view(thread_id)));
    }
    let root = state.user_root();
    let revision = store::apply(&root, thread_id, next.as_ref()).map_err(|error| {
        tracing::warn!(target: "thread_safety", %error, thread_id, "state write failed");
        WriteError::Storage(error.to_string())
    })?;
    let (view, payload) = with_cache_mut(|cache| {
        cache.revision = revision;
        match &next {
            Some(row) => cache.rows.insert(thread_id.to_owned(), row.clone()),
            None => cache.rows.remove(thread_id),
        };
        let view = cache.view(thread_id);
        let mobile = request
            .mobile
            .as_ref()
            .filter(|_| request.initiator == Initiator::Mobile);
        let payload = ThreadSafetyChangedPayload {
            revision,
            initiator: request.initiator,
            reason: request.reason,
            global_level: cache.global(),
            conversation_id: Some(thread_id.to_owned()),
            level: Some(view.level),
            source: Some(view.source),
            expires_at: view.expires_at,
            device_id: mobile.map(|m| m.device_id.clone()),
            device_name: mobile.map(|m| m.device_name.clone()),
        };
        (view, payload)
    });
    broadcast(&payload);
    Ok(view)
}

/// 对话删除之后（`thread_delete` 提交后的收尾里调）：删状态行与插件登记（§9.1），清缓存、
/// revision +1、广播 `thread_deleted`。删前没有状态行时只清插件登记，不广播。
pub(crate) async fn on_thread_deleted(state: &AppState, thread_id: &str) {
    let _guard = WRITE_LOCK.lock().await;
    let root = state.user_root();
    let had_row = store::open(&root).and_then(|conn| store::delete_for_thread(&conn, thread_id));
    let had_row = match had_row {
        Ok(had_row) => had_row,
        Err(error) => {
            tracing::warn!(target: "thread_safety", %error, thread_id, "delete rows failed");
            false
        }
    };
    if !had_row && with_cache(state, |cache| !cache.rows.contains_key(thread_id)) {
        return;
    }
    let bumped = store::bump_only(&root);
    let payload = with_cache_mut(|cache| {
        cache.rows.remove(thread_id);
        let revision = match &bumped {
            Ok(revision) => *revision,
            Err(error) => {
                tracing::warn!(target: "thread_safety", %error, "revision bump failed on delete");
                return None;
            }
        };
        cache.revision = revision;
        Some(ThreadSafetyChangedPayload {
            revision,
            initiator: Initiator::Host,
            reason: Reason::ThreadDeleted,
            global_level: cache.global(),
            conversation_id: Some(thread_id.to_owned()),
            level: Some(cache.global()),
            source: Some(Source::Global),
            expires_at: None,
            device_id: None,
            device_name: None,
        })
    });
    if let Some(payload) = payload {
        broadcast(&payload);
    }
    drop(_guard);
    expiry::reschedule();
}

/// §9.4 前端旧数据一次性导入。返回导入条数；已导入过返回 0。
pub(crate) async fn import(
    state: &AppState,
    entries: Vec<(String, Level)>,
) -> Result<usize, WriteError> {
    let _guard = WRITE_LOCK.lock().await;
    let now = now_ms();
    let rows: Vec<(String, Row)> = entries
        .into_iter()
        .filter(|(id, _)| super::valid_thread_id(id))
        .map(|(id, level)| {
            let row = Row {
                level,
                source: Source::Desktop,
                expires_at: None,
                device_id: None,
                device_name: None,
                updated_at: now,
            };
            (id, row)
        })
        .collect();
    let root = state.user_root();
    // 先确保缓存属于当前账号，再导入。
    with_cache(state, |_| ());
    let Some((revision, written)) = store::import(&root, &rows).map_err(|error| {
        tracing::warn!(target: "thread_safety", %error, "import failed");
        WriteError::Storage(error.to_string())
    })?
    else {
        return Ok(0);
    };
    let payload = with_cache_mut(|cache| {
        cache.revision = revision;
        for (id, row) in &written {
            cache.rows.insert(id.clone(), row.clone());
        }
        ThreadSafetyChangedPayload {
            revision,
            initiator: Initiator::Host,
            reason: Reason::Imported,
            global_level: cache.global(),
            conversation_id: None,
            level: None,
            source: None,
            expires_at: None,
            device_id: None,
            device_name: None,
        }
    });
    broadcast(&payload);
    Ok(written.len())
}
