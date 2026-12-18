//! 渠道对话统一在这里持索引锁、组装消息并写入 `thread_db`。
//! `segment` 存的是前端渲染结构，宿主也必须按 `ChatSegment`（camelCase）写入，
//! 否则重启后侧栏虽有对话，打开却没有正文。

use crate::commands::error::SerializableError;
use crate::state::{AccountScope, AppState};
use crate::storage::db::user_db_pool::{self, PooledUserDb};
use std::sync::Arc;

pub(crate) use super::channel_segments::TurnSegment;
use super::channel_segments::{history_from_segments, next_thread_id};
use super::channel_turn_write;
use super::thread_agent_create::META_MODEL_KEY;
use super::thread_db;
use super::types::{thread_err, ThreadInfo};

/// 只借用 `AppState` 的账号作用域和索引锁。渠道与 Tauri 命令都写 `thread` 表，
/// 必须共用同一把锁，不能在渠道侧另建互斥量。
#[derive(Clone)]
pub(crate) struct ChannelThreads<'a> {
    account_scope: Arc<AccountScope>,
    index_lock: &'a tokio::sync::Mutex<()>,
}

impl<'a> From<&'a AppState> for ChannelThreads<'a> {
    fn from(state: &'a AppState) -> Self {
        Self {
            account_scope: state.account_scope.clone(),
            index_lock: &state.conversations_index_lock,
        }
    }
}

impl<'a> ChannelThreads<'a> {
    fn open(&self) -> Result<rusqlite::Connection, SerializableError> {
        crate::storage::db::open_user_db(&self.account_scope.user_root())
            .map_err(|e| thread_err("channel_thread.open_user_db", e))
    }

    /// 确保渠道对话存在，并把它挂到该会话绑定的项目下。
    ///
    /// 标题只在"还没有标题"时写：用户可能在桌面端重命名过，用入站消息覆盖掉会很粗鲁；
    /// 而 `!new` 起的对话本来就是空标题，正好由它之后的第一条消息命名。
    pub(crate) async fn ensure_thread(
        &self,
        thread_id: &str,
        title: &str,
        workspace_uuid: Option<&str>,
    ) -> Result<(), SerializableError> {
        let _guard = self.index_lock.lock().await;
        let conn = self.open()?;
        if let Some(existing) = thread_db::get_thread(&conn, thread_id)
            .map_err(|e| thread_err("channel_thread.get", e))?
        {
            if existing.title.trim().is_empty() {
                thread_db::update_thread_retrying(
                    &conn,
                    thread_id,
                    thread_db::ThreadUpdatePatch {
                        title: Some(title.to_owned()),
                        ..thread_db::ThreadUpdatePatch::default()
                    },
                )
                .map_err(|e| thread_err("channel_thread.title", e))?;
            }
            return Ok(());
        }
        let now = chrono::Utc::now().timestamp_millis();
        thread_db::upsert_thread(
            &conn,
            &ThreadInfo {
                id: thread_id.to_owned(),
                title: title.to_owned(),
                created_at: now,
                updated_at: now,
                is_pinned: false,
                msg_count: 0,
                token_count: 0,
                summary: None,
                workspace_uuid: workspace_uuid.map(str::to_owned),
                cache_epoch: 1,
                history_trim_fingerprint: String::new(),
                structure_fingerprint: String::new(),
                scope_fingerprint: String::new(),
                model_config_fingerprint: String::new(),
                cache_boundary_pending: None,
                usage_segment_id: None,
                mode_signature: None,
                forked_from: None,
                archived_at: None,
            },
        )
        .map_err(|e| thread_err("channel_thread.upsert", e))?;
        thread_db::save_messages_retrying(&conn, thread_id, "[]", 0, None)
            .map_err(|e| thread_err("channel_thread.init_messages", e))?;
        if let Some(uuid) = workspace_uuid {
            thread_db::bind_workspace(&conn, uuid, thread_id)
                .map_err(|e| thread_err("channel_thread.bind_workspace", e))?;
        }
        Ok(())
    }

    /// 记下对面说的这句话。
    ///
    /// 入站与回复分两次写，是因为远端一轮可能要跑一分钟：先落库，桌面端就能立刻看见
    /// "对方问了什么"并眼看着它被回答，而不是整轮结束才凭空出现一问一答。
    pub(crate) async fn append_inbound(
        &self,
        thread_id: &str,
        text: &str,
    ) -> Result<(), SerializableError> {
        self.append_segment(thread_id, "user", "user", text).await
    }

    /// 用当前已知的内容整体重写这一轮 assistant 的过程。
    ///
    /// 整轮重写而不是逐段追加：一轮里的思考与回复是**边长边写**的（远端一轮可能跑一分
    /// 钟，桌面端要能看着它长出来），追加语义写不了"这段文字又长了 200 字"。落库只写本轮变了的
    /// 段，其余轮次不碰（见 [`channel_turn_write`]）。
    ///
    /// 同轮的所有 assistant segment 共用一个 `turn_id`：桌面端按 turn 归并渲染，思考、
    /// 工具卡片与最终回复只有同 turn 才会落在同一个气泡里。
    pub(crate) async fn replace_turn(
        &self,
        thread_id: &str,
        turn_id: &str,
        segments: &[TurnSegment],
    ) -> Result<(), SerializableError> {
        let _guard = self.index_lock.lock().await;
        self.borrow_db()?
            .run(|conn| channel_turn_write::replace_turn(conn, thread_id, turn_id, segments))
    }

    fn borrow_db(&self) -> Result<PooledUserDb, SerializableError> {
        user_db_pool::checkout(&self.account_scope.user_root())
            .map_err(|e| thread_err("channel_thread.open_user_db", e))
    }

    async fn append_segment(
        &self,
        thread_id: &str,
        role: &str,
        seg_type: &str,
        content: &str,
    ) -> Result<(), SerializableError> {
        let _guard = self.index_lock.lock().await;
        self.borrow_db()?.run(|conn| {
            channel_turn_write::append_segment(conn, thread_id, role, seg_type, content)
        })
    }

    /// 这条对话最近的若干轮，转成 sidecar 认识的 history 形状。
    ///
    /// 历史从库里读而不是从内存缓存读：渠道对话现在是真的落库了，再留一份内存副本只会
    /// 制造"重启后明明有记录却忘了上文"这种分叉。
    pub(crate) async fn thread_history(
        &self,
        thread_id: &str,
        max_items: usize,
        max_item_chars: usize,
    ) -> Result<Vec<serde_json::Value>, SerializableError> {
        let _guard = self.index_lock.lock().await;
        let conn = self.open()?;
        let raw = thread_db::load_messages(&conn, thread_id)
            .map_err(|e| thread_err("channel_thread.load_messages", e))?;
        let segments: Vec<serde_json::Value> = serde_json::from_str(&raw).unwrap_or_default();
        Ok(history_from_segments(&segments, max_items, max_item_chars))
    }

    /// 这个渠道会话名下的对话，最近活跃的在最前。
    pub(crate) async fn session_threads(
        &self,
        prefix: &str,
    ) -> Result<Vec<ChannelThreadSummary>, SerializableError> {
        let _guard = self.index_lock.lock().await;
        let conn = self.open()?;
        let rows = thread_db::threads_with_prefix(&conn, prefix)
            .map_err(|e| thread_err("channel_thread.session_threads", e))?;
        Ok(by_recent_activity(rows))
    }

    /// 这个会话当前所在的对话；名下还没有任何对话时 `None`。
    pub(crate) async fn active_thread(
        &self,
        prefix: &str,
    ) -> Result<Option<String>, SerializableError> {
        Ok(self
            .session_threads(prefix)
            .await?
            .into_iter()
            .next()
            .map(|item| item.id))
    }

    /// 把这条对话标成该会话当前活跃的那条（`!use` 挑回一条旧对话时用）。
    ///
    /// 只写自己那一行，不去清别人的：指针单调递增而选取取最大值，两者合起来天然自洽。
    pub(crate) async fn activate_thread(&self, thread_id: &str) -> Result<(), SerializableError> {
        let _guard = self.index_lock.lock().await;
        let conn = self.open()?;
        let activated_at = serde_json::Value::from(chrono::Utc::now().timestamp_millis());
        thread_db::modify_thread_meta(&conn, thread_id, |meta| {
            meta.insert(META_ACTIVATED_AT.to_owned(), activated_at.clone());
        })
        .map_err(|e| thread_err("channel_thread.activate", e))
    }

    /// 在同一个渠道会话下另起一条空对话，返回它的 id。
    ///
    /// 只建行、不搬上下文：下一条入站消息经 `active_thread` 自然落到这条新的上，
    /// 本轮剩下的话仍写回旧对话——正在回答的这一轮不该被劈成两半。
    ///
    /// 不用显式标活跃：新行的 `created_at` 就是此刻，已经是同前缀里最大的活跃时刻。
    pub(crate) async fn start_new_thread(
        &self,
        current_thread_id: &str,
    ) -> Result<String, SerializableError> {
        let workspace_uuid = {
            let _guard = self.index_lock.lock().await;
            let conn = self.open()?;
            thread_db::get_thread(&conn, current_thread_id)
                .map_err(|e| thread_err("channel_thread.get", e))?
                .and_then(|thread| thread.workspace_uuid)
        };
        let next = next_thread_id(current_thread_id);
        // 空标题：由它的第一条入站消息命名（见 `ensure_thread`）。
        self.ensure_thread(&next, "", workspace_uuid.as_deref())
            .await?;
        Ok(next)
    }

    /// 该对话记住的模型；没记过就是 `None`。
    pub(crate) async fn thread_model_key(
        &self,
        thread_id: &str,
    ) -> Result<Option<String>, SerializableError> {
        let _guard = self.index_lock.lock().await;
        self.borrow_db()?.run(|conn| {
            let meta = thread_db::thread_meta(conn, thread_id)
                .map_err(|e| thread_err("channel_thread.meta", e))?;
            Ok(meta
                .get(META_MODEL_KEY)
                .and_then(serde_json::Value::as_str)
                .map(str::to_owned))
        })
    }

    /// 让这条对话记住一个模型。只影响它自己，不动全局选择。
    pub(crate) async fn set_thread_model_key(
        &self,
        thread_id: &str,
        model_key: &str,
    ) -> Result<(), SerializableError> {
        self.set_meta_value(
            thread_id,
            META_MODEL_KEY,
            serde_json::Value::String(model_key.to_owned()),
            "channel_thread.set_model",
        )
        .await
    }

    /// 这条对话 `!plugin use` 过的插件；没有就是空表。
    pub(crate) async fn thread_plugins(
        &self,
        thread_id: &str,
    ) -> Result<Vec<String>, SerializableError> {
        let _guard = self.index_lock.lock().await;
        let conn = self.open()?;
        super::channel_thread_plugins::read_thread_plugins(&conn, thread_id)
            .map_err(|e| thread_err("channel_thread.meta", e))
    }

    /// 覆盖这条对话接入的插件。只影响它自己，`!new` 出来的新对话从空表开始。
    pub(crate) async fn set_thread_plugins(
        &self,
        thread_id: &str,
        plugin_ids: &[String],
    ) -> Result<(), SerializableError> {
        self.set_meta_value(
            thread_id,
            META_PLUGINS,
            serde_json::json!(plugin_ids),
            "channel_thread.set_plugins",
        )
        .await
    }

    async fn set_meta_value(
        &self,
        thread_id: &str,
        key: &str,
        value: serde_json::Value,
        step: &str,
    ) -> Result<(), SerializableError> {
        let _guard = self.index_lock.lock().await;
        let conn = self.open()?;
        if thread_db::get_thread(&conn, thread_id)
            .map_err(|e| thread_err("channel_thread.get", e))?
            .is_none()
        {
            return Err(thread_err(step, rusqlite::Error::QueryReturnedNoRows));
        }
        thread_db::modify_thread_meta(&conn, thread_id, |meta| {
            meta.insert(key.to_owned(), value.clone());
        })
        .map_err(|e| thread_err("channel_thread.set_meta", e))
    }
}

/// 渠道 `!plugin use` 记下的插件；模型键见 `thread_agent_create::META_MODEL_KEY`（与 Agent 新建的对话共用）。
pub(super) const META_PLUGINS: &str = "plugins";

/// 活跃指针在 `meta_json` 里的键。
const META_ACTIVATED_AT: &str = "channel_activated_at";

/// 一条渠道对话在历史清单里的样子。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ChannelThreadSummary {
    pub id: String,
    /// 可能是空串：`!new` 建出来还没说过话的对话没有标题。
    pub title: String,
    /// 最近一次成为活跃对话的时刻；从没被显式挑过就是创建时刻。
    pub activated_at: i64,
}

/// 按"最近活跃"降序排。
///
/// 缺 `channel_activated_at` 就回落 `created_at`：这套规则上线前的对话一条都没有这个键，
/// 而它们的语义正是"从没被显式挑过"，所以零迁移。
///
/// 同刻再按 id 降序兜底：`!new` 与 `activate` 都用毫秒，同一毫秒内两条不能没有定序，否则
/// "当前在哪条对话里"会随查询顺序抖。
fn by_recent_activity(rows: Vec<(String, String, i64, String)>) -> Vec<ChannelThreadSummary> {
    let mut items: Vec<ChannelThreadSummary> = rows
        .into_iter()
        .map(|(id, title, created_at, meta_json)| {
            let activated_at = serde_json::from_str::<serde_json::Value>(&meta_json)
                .ok()
                .and_then(|meta| meta.get(META_ACTIVATED_AT)?.as_i64())
                .unwrap_or(created_at);
            ChannelThreadSummary {
                id,
                title,
                activated_at,
            }
        })
        .collect();
    items.sort_by(|left, right| {
        right
            .activated_at
            .cmp(&left.activated_at)
            .then_with(|| right.id.cmp(&left.id))
    });
    items
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(id: &str, created_at: i64, meta: &str) -> (String, String, i64, String) {
        (
            id.to_owned(),
            "标题".to_owned(),
            created_at,
            meta.to_owned(),
        )
    }

    #[test]
    fn threads_without_the_pointer_fall_back_to_creation_time() {
        // 这套规则上线前的对话一条都没有这个键；它们的语义就是"从没被显式挑过"。
        let sorted = by_recent_activity(vec![
            row("old", 100, "{}"),
            row("new", 300, ""),
            row("mid", 200, "not json at all"),
        ]);
        let ids: Vec<&str> = sorted.iter().map(|item| item.id.as_str()).collect();
        assert_eq!(ids, ["new", "mid", "old"]);
    }

    #[test]
    fn an_explicit_choice_outranks_a_newer_conversation() {
        // `!use` 挑回旧对话的全部意义就在这里：它必须压过一条创建得更晚的。
        let sorted = by_recent_activity(vec![
            row("newer", 300, "{}"),
            row("chosen", 100, r#"{"channel_activated_at":500}"#),
        ]);
        assert_eq!(sorted[0].id, "chosen");
        assert_eq!(sorted[0].activated_at, 500);
    }

    #[test]
    fn the_same_millisecond_still_has_a_stable_order() {
        // 两条同刻必须定序，否则"当前在哪条对话里"会随查询顺序抖。
        let sorted = by_recent_activity(vec![row("a--1", 100, "{}"), row("a--2", 100, "{}")]);
        assert_eq!(sorted[0].id, "a--2");
    }
}
