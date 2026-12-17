//! 用户消息索引的来源分类：普通提问 / 其他对话来信 / 后台子代理结论 / 其它系统轮。
//!
//! 右侧问题导航按来源画不同的标签行，WebView 只拿到截断后的索引，所以分类在 Host
//! 按完整用户段做。来信的出处读 `metadata.peerMessages[0]`；子代理结论的 metadata 只有
//! `systemOrigin`（旧数据连它也没有），worker 标识与类型只能从 sidecar 生成的正文里解析
//! （`background_inbox` 的 `### 名称「标题」…\nworker_id: …`）。
//!
//! 5831152d9 起 sidecar 改为英文定稿（`### name "title" · status · took m:ss` /
//! `### name "title" asks`），旧对话落库的仍是中文，两种格式都要认。

use serde_json::Value;

#[cfg(feature = "gui")]
use super::conversations::ThreadUserMessageSummary;
#[cfg(feature = "gui")]
use super::thread_paging::UserMessageSummary;

pub(super) const SOURCE_USER: &str = "user";
pub(super) const SOURCE_PEER: &str = "peer";
pub(super) const SOURCE_SUBAGENT: &str = "subagent";

/// 与 `SystemOrigin` 的 serde 值、前端 `SYSTEM_ORIGIN_*` 同值。
const ORIGIN_PEER_MESSAGE: &str = "peer_message";
const ORIGIN_SUBAGENT_RESULTS: &str = "subagent_results";

/// 与 sidecar `background_inbox` 的三种送达标题开头、前端 `subagentWakeText` 同值：
/// 前三个是中文旧格式，后三个是英文定稿（`SUBAGENT_HEADER` / `TASK_HEADER` / `QUESTION_HEADER`）。
const SUBAGENT_WAKE_MARKERS: [&str; 6] = [
    "【后台子代理结论送达】",
    "【后台任务结果送达】",
    "【子代理提问】",
    "[Background subagent results]",
    "[Background task results]",
    "[Subagent question]",
];
const ENTRY_HEADING_PREFIX: &str = "\n### ";
const WORKER_ID_PREFIX: &str = "worker_id: ";

/// 段标题里名称与标题的定界：标题从 `open` 之后开始，到最先出现的一个 `closes` 为止。
struct HeadingFormat {
    open: &'static str,
    closes: &'static [&'static str],
}

/// 中文 `名称「标题」· …` / `名称「标题」提问`；英文 `name "title" · …` / `name "title" asks`。
const HEADING_FORMATS: [HeadingFormat; 2] = [
    HeadingFormat {
        open: "「",
        closes: &["」"],
    },
    HeadingFormat {
        open: " \"",
        closes: &["\" · ", "\" asks"],
    },
];

/// 随用户消息索引下发的来源；`source` 取 [`SOURCE_USER`] / [`SOURCE_PEER`] /
/// [`SOURCE_SUBAGENT`]，其它系统轮原样取 `systemOrigin`。
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ThreadUserMessageOrigin {
    pub source: String,
    pub system_origin: Option<String>,
    pub peer_from_thread_id: Option<String>,
    pub peer_from_title: Option<String>,
    pub source_at: Option<i64>,
    pub worker_id: Option<String>,
    pub worker_name: Option<String>,
    pub worker_title: Option<String>,
}

/// 用户段：逐段行用 `segType`，旧格式整段数组里可能只有 `role`。
pub(super) fn is_user_segment(segment: &Value) -> bool {
    segment.get("segType").and_then(Value::as_str) == Some("user")
        || segment.get("role").and_then(Value::as_str) == Some("user")
}

/// 索引投影 → IPC DTO；来源在投影时已按完整正文算好，这里只搬字段。
#[cfg(feature = "gui")]
impl From<UserMessageSummary> for ThreadUserMessageSummary {
    fn from(message: UserMessageSummary) -> Self {
        Self {
            id: message.id,
            turn_id: message.turn_id,
            seq_no: message.seq_no,
            created_at: message.created_at,
            content: message.content,
            model_key: message.model_key,
            origin: message.origin,
        }
    }
}

fn non_empty(value: Option<&str>) -> Option<String> {
    value
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_owned)
}

fn peer_origin(first: Option<&Value>, system_origin: Option<String>) -> ThreadUserMessageOrigin {
    let field = |key: &str| non_empty(first.and_then(|msg| msg.get(key)).and_then(Value::as_str));
    ThreadUserMessageOrigin {
        source: SOURCE_PEER.to_owned(),
        system_origin,
        peer_from_thread_id: field("from_thread_id"),
        peer_from_title: field("from_title"),
        source_at: first
            .and_then(|msg| msg.get("created_at_ms"))
            .and_then(Value::as_i64),
        ..ThreadUserMessageOrigin::default()
    }
}

fn one_line(text: &str) -> Option<String> {
    non_empty(Some(
        text.split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .as_str(),
    ))
}

/// 段首的名称与标题：取名称不跨行、开定界符最靠前的那种格式；标题可能跨行，压成一行。
fn heading_name_title(block: &str) -> (Option<String>, Option<String>) {
    let Some((format, open_at)) = HEADING_FORMATS
        .iter()
        .filter_map(|format| block.find(format.open).map(|at| (format, at)))
        .filter(|(_, at)| !block[..*at].contains('\n'))
        .min_by_key(|(_, at)| *at)
    else {
        return (None, None);
    };
    let rest = &block[open_at + format.open.len()..];
    let title = format
        .closes
        .iter()
        .filter_map(|close| rest.find(close))
        .min()
        .and_then(|end| one_line(&rest[..end]));
    (non_empty(Some(&block[..open_at])), title)
}

/// 取正文里第一个任务段的名称、标题与 worker 标识。
fn subagent_origin(content: &str, system_origin: Option<String>) -> ThreadUserMessageOrigin {
    let mut origin = ThreadUserMessageOrigin {
        source: SOURCE_SUBAGENT.to_owned(),
        system_origin,
        ..ThreadUserMessageOrigin::default()
    };
    let Some(start) = content.find(ENTRY_HEADING_PREFIX) else {
        return origin;
    };
    let block = &content[start + ENTRY_HEADING_PREFIX.len()..];
    (origin.worker_name, origin.worker_title) = heading_name_title(block);
    let next_entry = block.find(ENTRY_HEADING_PREFIX).unwrap_or(block.len());
    origin.worker_id = block[..next_entry]
        .lines()
        .find_map(|line| line.strip_prefix(WORKER_ID_PREFIX))
        .and_then(|id| non_empty(Some(id)));
    origin
}

/// 按完整用户段（未截断的正文 + metadata）判断来源。
pub(crate) fn classify(segment: &Value) -> ThreadUserMessageOrigin {
    let metadata = segment.get("metadata");
    let system_origin = non_empty(
        metadata
            .and_then(|meta| meta.get("systemOrigin"))
            .and_then(Value::as_str),
    );
    let peer_messages = metadata
        .and_then(|meta| meta.get("peerMessages"))
        .and_then(Value::as_array)
        .filter(|list| !list.is_empty());
    if system_origin.as_deref() == Some(ORIGIN_PEER_MESSAGE) || peer_messages.is_some() {
        return peer_origin(peer_messages.and_then(|list| list.first()), system_origin);
    }
    let content = segment
        .get("content")
        .and_then(Value::as_str)
        .unwrap_or_default();
    if system_origin.as_deref() == Some(ORIGIN_SUBAGENT_RESULTS)
        || SUBAGENT_WAKE_MARKERS
            .iter()
            .any(|marker| content.starts_with(marker))
    {
        return subagent_origin(content, system_origin);
    }
    ThreadUserMessageOrigin {
        source: system_origin
            .clone()
            .unwrap_or_else(|| SOURCE_USER.to_owned()),
        system_origin,
        ..ThreadUserMessageOrigin::default()
    }
}

#[cfg(test)]
#[path = "thread_user_source_tests.rs"]
mod tests;
