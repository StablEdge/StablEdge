//! 分组的数据：宿主 `folders.list` 应答的解析，和上次 `/folders` 列出的那份（序号就指它）。
//!
//! 列出的那份放在本模块的静态量里而不是 `App` 上：`/folders` 的状态只有这一小块，`App` 已经
//! 很大（`app/mod.rs` 贴着行数上限）。只有界面线程读写。

use std::sync::Mutex;

use serde_json::Value;

use crate::protocol::folders::fields::{
    ASSIGNMENTS, FOLDERS, FOLDER_ID, ID, NAME, PINNED, THREAD_ID, WORKSPACE_ID,
};

/// 一个分组（终端只用到这几项；图标、颜色是图形版侧栏的）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Folder {
    pub id: String,
    pub name: String,
    pub pinned: bool,
}

/// 一个项目的分组与归属；`folders` 是宿主排好的显示顺序（置顶在前）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Snapshot {
    pub workspace_id: String,
    pub folders: Vec<Folder>,
    /// 对话 id → 分组 id。
    pub assignments: Vec<(String, String)>,
}

fn text(v: &Value, key: &str) -> String {
    v.get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()
}

fn items<'a>(v: &'a Value, key: &str) -> impl Iterator<Item = &'a Value> {
    v.get(key).and_then(Value::as_array).into_iter().flatten()
}

impl Snapshot {
    /// 解析 `folders.list` 的应答；缺的字段当空。
    pub fn parse(reply: &Value) -> Self {
        Self {
            workspace_id: text(reply, WORKSPACE_ID),
            folders: items(reply, FOLDERS)
                .map(|f| Folder {
                    id: text(f, ID),
                    name: text(f, NAME),
                    pinned: f.get(PINNED).and_then(Value::as_bool) == Some(true),
                })
                .collect(),
            assignments: items(reply, ASSIGNMENTS)
                .map(|a| (text(a, THREAD_ID), text(a, FOLDER_ID)))
                .collect(),
        }
    }

    /// 这条对话在哪个分组（不在任何分组时 `None`）。
    pub fn folder_of(&self, thread_id: &str) -> Option<&str> {
        self.assignments
            .iter()
            .find(|(thread, _)| thread == thread_id)
            .map(|(_, folder)| folder.as_str())
    }

    /// 这个分组里有几条对话。
    pub fn count(&self, folder_id: &str) -> usize {
        self.assignments
            .iter()
            .filter(|(_, folder)| folder == folder_id)
            .count()
    }
}

/// 上次 `/folders` 列出的分组。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Listed {
    pub workspace_id: String,
    /// 项目名（提示和重列用）。
    pub project: String,
    pub folders: Vec<Folder>,
    /// 之后收到过这个项目的 `folders_changed`：用序号前先跟宿主核对。
    pub stale: bool,
}

struct State {
    listed: Option<Listed>,
    /// 等第二次确认删除的分组 id。
    pending_delete: Option<String>,
}

static STATE: Mutex<State> = Mutex::new(State {
    listed: None,
    pending_delete: None,
});

fn with<R>(f: impl FnOnce(&mut State) -> R) -> R {
    let mut state = STATE
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    f(&mut state)
}

/// 记下这次列出的分组。
pub fn remember(listed: Listed) {
    with(|state| state.listed = Some(listed));
}

/// 上次列出的那份（没列过时 `None`）。
pub fn listed() -> Option<Listed> {
    with(|state| state.listed.clone())
}

/// 推送 `folders_changed`（`{workspace_id?}`）：列出的是这个项目（或没说哪个项目）就记成过期。
pub fn on_changed(data: &Value) {
    let changed = data.get(WORKSPACE_ID).and_then(Value::as_str);
    with(|state| {
        if let Some(listed) = state.listed.as_mut() {
            if changed.is_none_or(|id| id == listed.workspace_id) {
                listed.stale = true;
            }
        }
    });
}

/// 删除要连着说两次：这次是第二次（同一个分组）就返回 true 并清掉记号，否则记下等下一次。
pub fn confirm_delete(folder_id: &str) -> bool {
    with(|state| match state.pending_delete.take() {
        Some(pending) if pending == folder_id => true,
        _ => {
            state.pending_delete = Some(folder_id.to_owned());
            false
        }
    })
}

/// 中间做了别的事：删除确认作废。
pub fn clear_pending() {
    with(|state| state.pending_delete = None);
}
