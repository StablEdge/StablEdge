//! 每轮随请求下发的主从关系（P2a，`docs/mode/主从对话归属方案.md` §6.2）。
//!
//! 宿主按当前 thread 从 `thread_link` 查出：本对话作为主对话时名下的从对话、本对话作为从对话时
//! 所挂的主对话，sidecar 写成 head 的 `co_conversations` / `lead_conversation`。前端不参与，
//! 也就伪造不了。P2a 只列关系，不带状态（空闲 / 报错 / report_seq 留给 P2b）。
//! 序列化只写新字段名；反序列化兼容改名前的 `sub_conversations` / `main_conversation`。
//!
//! 标题与项目名是用户（或自动命名）写的文本，可能带伪造的 definition / peer-message 标签：
//! 这里压成一行、截断并中和；sidecar 书写时还会再做一遍 Definition 标签转义。

use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use super::constants::{TURN_CONTEXT_ELLIPSIS, TURN_CONTEXT_TEXT_MAX_CHARS};
use crate::storage::db::thread_link_context::{self as store, LinkedThread};

/// 关系另一端的对话。`workspace_name` 只在两端不在同一项目时给出（对端是全局对话时为 `None`）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LinkedConversation {
    pub thread_id: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_name: Option<String>,
    #[serde(default)]
    pub cross_workspace: bool,
}

/// 下发给 sidecar 的 `thread_links`：两项都是权威值，空列表 / `None` 表示没有。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ThreadLinkTurnContext {
    #[serde(default, alias = "sub_conversations")]
    pub co_conversations: Vec<LinkedConversation>,
    #[serde(default, alias = "main_conversation")]
    pub lead_conversation: Option<LinkedConversation>,
}

/// 压成一行、截到上限并中和伪造标签。
pub(crate) fn clean_text(text: &str) -> String {
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let clipped = if flat.chars().count() > TURN_CONTEXT_TEXT_MAX_CHARS {
        let mut head: String = flat.chars().take(TURN_CONTEXT_TEXT_MAX_CHARS - 1).collect();
        head.push(TURN_CONTEXT_ELLIPSIS);
        head
    } else {
        flat
    };
    crate::peer::format::neutralize(&clipped)
}

fn view(linked: LinkedThread) -> LinkedConversation {
    let workspace_name = linked
        .workspace_name
        .filter(|_| linked.cross_workspace)
        .map(|name| clean_text(&name))
        .filter(|name| !name.is_empty());
    LinkedConversation {
        thread_id: linked.thread_id,
        title: clean_text(&linked.title),
        workspace_name,
        cross_workspace: linked.cross_workspace,
    }
}

/// 当前对话的主从关系。
pub fn for_thread(conn: &Connection, thread_id: &str) -> rusqlite::Result<ThreadLinkTurnContext> {
    Ok(ThreadLinkTurnContext {
        co_conversations: store::sub_conversations(conn, thread_id)?
            .into_iter()
            .map(view)
            .collect(),
        lead_conversation: store::main_conversation(conn, thread_id)?.map(view),
    })
}

#[cfg(test)]
#[path = "turn_context_tests.rs"]
mod tests;
