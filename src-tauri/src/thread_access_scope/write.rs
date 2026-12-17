//! 对话访问范围的唯一写入入口。
//!
//! 核心（[`apply_at`]、[`inherit_at`]、[`forget_at`]）只认账号目录，不依赖 `AppHandle`；外层
//! （[`write`]、[`inherit`]、[`on_thread_deleted`]）持 [`WRITE_LOCK`]、取全局值、广播。
//! 外层只要 `AppState`：分叉继承（[`inherit`]）图形版与纯终端宿主（手机分叉）共用。
use std::path::Path;

use crate::state::AppState;

use super::{
    broadcast, store, Reason, Row, ScopeValue, StateView, ThreadAccessScopeChangedPayload, CACHE,
    WRITE_LOCK,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum WriteOp {
    Set(ScopeValue),
    /// 分叉：新对话照抄来源对话的覆盖（来源没有覆盖，新对话也没有）。
    Inherit {
        from: String,
    },
    /// 分叉时没能照抄来源：把新对话固定成受限。与此刻全局相同也写成覆盖，之后全局放宽它也不跟着变。
    InheritFallback,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct WriteRequest {
    pub thread_id: String,
    pub op: WriteOp,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum WriteError {
    Storage(String),
    /// 对话不存在，或传来的不是真实对话 id。
    NotFound,
}

/// 一次写入的结果：`payload` 为 `None` 表示状态没变，不广播。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Change {
    pub view: StateView,
    pub payload: Option<ThreadAccessScopeChangedPayload>,
}

/// 新的覆盖值，`None` 表示没有行（跟随全局）。
///
/// 设的值与此刻全局相同就删行：选菜单里带「默认」标签的那项，就是回到跟随全局。
/// 行一旦写下就留着，之后全局怎么变都不动它，直到用户手动改回。
pub(crate) fn next_scope(
    op: &WriteOp,
    from: Option<ScopeValue>,
    global: ScopeValue,
) -> Option<ScopeValue> {
    match op {
        WriteOp::Set(scope) if *scope == global => None,
        WriteOp::Set(scope) => Some(*scope),
        WriteOp::Inherit { .. } => from,
        WriteOp::InheritFallback => Some(ScopeValue::Restricted),
    }
}

/// 只有库里存在的真实对话才能设（挡掉草稿键、已删对话、随手传来的 id）。
pub(crate) fn require_thread(root: &Path, thread_id: &str) -> Result<(), WriteError> {
    if !crate::thread_safety::valid_thread_id(thread_id) {
        return Err(WriteError::NotFound);
    }
    match crate::thread_safety::thread_exists(root, thread_id) {
        Ok(true) => Ok(()),
        Ok(false) => Err(WriteError::NotFound),
        Err(error) => Err(WriteError::Storage(error.to_string())),
    }
}

pub(crate) fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// 写入核心：整段持缓存写锁，库与缓存要么都变要么都不变。
pub(crate) fn apply_at(
    root: &Path,
    request: &WriteRequest,
    global: ScopeValue,
    now: i64,
) -> Result<Change, WriteError> {
    let thread_id = request.thread_id.as_str();
    let mut cache = CACHE.write().unwrap_or_else(|e| e.into_inner());
    if !cache.ensure(root) {
        return Err(WriteError::Storage(
            "thread access scope state is unavailable".into(),
        ));
    }
    let scope_of = |id: &str| cache.rows.get(id).map(|row| row.scope);
    let current = scope_of(thread_id);
    let (from, reason) = match &request.op {
        WriteOp::Set(_) => (None, Reason::Set),
        WriteOp::Inherit { from } => (scope_of(from), Reason::Inherited),
        WriteOp::InheritFallback => (None, Reason::Inherited),
    };
    let next = next_scope(&request.op, from, global);
    if next == current {
        return Ok(Change {
            view: cache.view(thread_id, global),
            payload: None,
        });
    }
    let row = next.map(|scope| Row {
        scope,
        updated_at: now,
    });
    let revision = store::apply(root, thread_id, row).map_err(|error| {
        tracing::warn!(target: "thread_access_scope", %error, thread_id, "state write failed");
        WriteError::Storage(error.to_string())
    })?;
    cache.revision = revision;
    match row {
        Some(row) => cache.rows.insert(thread_id.to_owned(), row),
        None => cache.rows.remove(thread_id),
    };
    Ok(Change {
        view: cache.view(thread_id, global),
        payload: Some(ThreadAccessScopeChangedPayload {
            revision,
            reason,
            conversation_id: thread_id.to_owned(),
            scope: next,
        }),
    })
}

/// 分叉继承核心：照抄来源的覆盖；抄不成（来源不在了、写库失败）就把新对话固定成受限，宁紧勿松。
/// 连受限也写不进去才返回错误，调用方据此拦住这次分叉。
pub(crate) fn inherit_at(
    root: &Path,
    source_id: &str,
    target_id: &str,
    global: ScopeValue,
    now: i64,
) -> Result<Change, WriteError> {
    require_thread(root, target_id)?;
    let request = |op: WriteOp| WriteRequest {
        thread_id: target_id.to_owned(),
        op,
    };
    let copied = require_thread(root, source_id).and_then(|()| {
        let from = source_id.to_owned();
        apply_at(root, &request(WriteOp::Inherit { from }), global, now)
    });
    copied.or_else(|error| {
        tracing::warn!(
            target: "thread_access_scope",
            ?error,
            source_id,
            target_id,
            "inherit failed, pinning the new thread to restricted"
        );
        apply_at(root, &request(WriteOp::InheritFallback), global, now)
    })
}

/// 对话删除后的清理核心：删覆盖行。删前有行才 revision +1 并给出要广播的载荷。
pub(crate) fn forget_at(root: &Path, thread_id: &str) -> Option<ThreadAccessScopeChangedPayload> {
    let mut cache = CACHE.write().unwrap_or_else(|e| e.into_inner());
    let owns_cache = cache.root.as_deref() == Some(root);
    if owns_cache {
        cache.rows.remove(thread_id);
    }
    let revision = match store::forget(root, thread_id) {
        Ok(Some(revision)) => revision,
        Ok(None) => return None,
        Err(error) => {
            tracing::warn!(target: "thread_access_scope", %error, thread_id, "delete row failed");
            return None;
        }
    };
    if owns_cache {
        cache.revision = revision;
    }
    Some(ThreadAccessScopeChangedPayload {
        revision,
        reason: Reason::ThreadDeleted,
        conversation_id: thread_id.to_owned(),
        scope: None,
    })
}

/// 两个对外写入口共用：持锁、锁内现取全局值（与 `user_config` 保持一致）、执行、有变化才广播。
async fn commit(
    state: &AppState,
    apply: impl FnOnce(&Path, ScopeValue) -> Result<Change, WriteError>,
) -> Result<StateView, WriteError> {
    let _guard = WRITE_LOCK.lock().await;
    let global = ScopeValue::from(&state.user_config.read().await.access_scope);
    let root = state.user_root();
    let change = apply(&root, global)?;
    if let Some(payload) = &change.payload {
        broadcast(payload);
    }
    Ok(change.view)
}

/// 改一个对话的访问范围（桌面本机的图形版命令与终端桥 `settings.safety.set` 共用；调用方先 [`require_thread`]）。
pub(crate) async fn write(
    state: &AppState,
    request: WriteRequest,
) -> Result<StateView, WriteError> {
    commit(state, |root, global| {
        apply_at(root, &request, global, now_ms())
    })
    .await
}

/// 分叉出的新对话继承来源对话的访问范围，规则见 [`inherit_at`]。
pub(crate) async fn inherit(
    state: &AppState,
    source_id: &str,
    target_id: &str,
) -> Result<StateView, WriteError> {
    commit(state, |root, global| {
        inherit_at(root, source_id, target_id, global, now_ms())
    })
    .await
}

/// 对话删除之后（`thread_delete` 提交后的收尾里调）：删覆盖行；有行才广播 `thread_deleted`。
/// 清理不依赖窗口句柄，拿不到句柄时只是不广播。
pub(crate) async fn on_thread_deleted(root: &Path, thread_id: &str) {
    let _guard = WRITE_LOCK.lock().await;
    let Some(payload) = forget_at(root, thread_id) else {
        return;
    };
    broadcast(&payload);
}
