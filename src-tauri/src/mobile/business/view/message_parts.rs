//! 消息窗口里的特殊条目：附件与对话引用（messageAttachments.ts）、系统提示（内容见 notices.rs）。
//! 提问历史在 question_history.rs。

use std::collections::HashMap;
use std::sync::OnceLock;

use regex::{Captures, Regex};
use serde_json::Value;

use super::budget::js_trim;
use super::messages::{Attachment, Message, NoticeMessage, Quote};
use super::notices::notice_hint;
use super::types::seg;
use super::{Segment, Thread};

const KIND_NOTICE: &str = "notice";
const DIRECTORY_KIND: &str = "directory";
const DIRECTORY_MIME: &str = "inode/directory";
const DEFAULT_MIME: &str = "application/octet-stream";
/// 桌面附件标记 `<file:id|name|path|kind?>`（messageAttachments.ts `FILE_MARKER_RE`）。
const FILE_MARKER: &str = r"<file:([^|>]+)\|([^|>]+)\|([^>|]*)(?:\|([^>]+))?>";
/// 对话引用 `<conversation:["标题","thread-id"]>`（`QUOTE_MARKER_RE`）。
const QUOTE_MARKER: &str = r"<conversation:(\[[^<>]*\])>";
/// 附件扩展名 → MIME（messageAttachments.ts `MIME_BY_EXT`）。
const MIME_BY_EXT: &[(&str, &str)] = &[
    ("png", "image/png"),
    ("jpg", "image/jpeg"),
    ("jpeg", "image/jpeg"),
    ("gif", "image/gif"),
    ("webp", "image/webp"),
    ("heic", "image/heic"),
    ("pdf", "application/pdf"),
    ("txt", "text/plain"),
    ("md", "text/markdown"),
    ("csv", "text/csv"),
    ("json", "application/json"),
    ("zip", "application/zip"),
    (
        "docx",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ),
    (
        "xlsx",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ),
    (
        "pptx",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ),
    ("mp3", "audio/mpeg"),
    ("m4a", "audio/mp4"),
    ("mp4", "video/mp4"),
    ("mov", "video/quicktime"),
];

fn cached(cell: &'static OnceLock<Regex>, pattern: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(pattern).expect("message marker pattern is valid"))
}

/// messageAttachments.ts `mimeOf`。
fn mime_of(name: &str, directory: bool) -> String {
    if directory {
        return DIRECTORY_MIME.to_owned();
    }
    let ext = name
        .rsplit_once('.')
        .map_or(String::new(), |(_, ext)| ext.to_lowercase());
    let found = MIME_BY_EXT.iter().find(|(key, _)| *key == ext);
    found.map_or(DEFAULT_MIME, |(_, mime)| mime).to_owned()
}

/// 正文里的一个桌面附件标记（messageAttachments.ts `FileMarker`，`mime` 已按 `mimeOf` 算好）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileMarkerRef {
    pub id: String,
    pub name: String,
    pub path: String,
    pub mime: String,
    /// 整个标记原文。
    pub marker: String,
}

/// messageAttachments.ts `fileMarkersOf`：正文里的附件标记，按出现顺序（下标即推给手机的 `<file:{i}>`）。
pub fn file_markers_of(content: &str) -> Vec<FileMarkerRef> {
    static FILE: OnceLock<Regex> = OnceLock::new();
    cached(&FILE, FILE_MARKER)
        .captures_iter(content)
        .map(|caps| {
            let directory = caps
                .get(4)
                .is_some_and(|kind| kind.as_str() == DIRECTORY_KIND);
            FileMarkerRef {
                id: caps[1].to_owned(),
                name: caps[2].to_owned(),
                path: caps[3].to_owned(),
                mime: mime_of(&caps[2], directory),
                marker: caps[0].to_owned(),
            }
        })
        .collect()
}

/// 附件、对话引用摘出来之后的用户正文。
pub struct SplitText {
    pub text: String,
    pub attachments: Vec<Attachment>,
    pub quotes: Vec<Quote>,
}

/// messageAttachments.ts `splitAttachments`：附件标记换成 `<file:{下标}>`（不外发本机路径），
/// 对话引用摘进 `quotes`；摘了引用才收拾首尾空白。
pub fn split_attachments(content: &str, sizes: &HashMap<String, u64>) -> SplitText {
    static FILE: OnceLock<Regex> = OnceLock::new();
    static QUOTE: OnceLock<Regex> = OnceLock::new();
    let mut attachments = Vec::new();
    let mut quotes = Vec::new();
    let text = cached(&FILE, FILE_MARKER).replace_all(content, |caps: &Captures<'_>| {
        let name = caps[2].to_owned();
        let directory = caps
            .get(4)
            .is_some_and(|kind| kind.as_str() == DIRECTORY_KIND);
        attachments.push(Attachment {
            id: caps[1].to_owned(),
            mime: mime_of(&name, directory),
            size: sizes.get(&caps[3]).copied(),
            name,
        });
        format!("<file:{}>", attachments.len() - 1)
    });
    let text = cached(&QUOTE, QUOTE_MARKER).replace_all(&text, |caps: &Captures<'_>| {
        let parsed: Option<Vec<Value>> = serde_json::from_str(&caps[1]).ok();
        let item = |index: usize| parsed.as_ref().and_then(|items| items.get(index));
        let title = item(0).and_then(Value::as_str);
        match item(1).and_then(Value::as_str).filter(|id| !id.is_empty()) {
            Some(id) => {
                quotes.push(Quote {
                    conversation_id: id.to_owned(),
                    title: title.unwrap_or(id).to_owned(),
                });
                String::new()
            }
            None => caps[0].to_owned(),
        }
    });
    let text = if quotes.is_empty() {
        text.into_owned()
    } else {
        js_trim(&text).to_owned()
    };
    SplitText {
        text,
        attachments,
        quotes,
    }
}

/// bridgeNotices.ts L188 `noticeOf`：画成系统提示的用户段。有呈现提示（`SegmentHints::notice`）用提示，
/// 没有就按宿主语言现算（notices.rs）。
pub fn notice_of(thread: &Thread<'_>, segment: &Segment) -> Option<Message> {
    if segment.seg_type != seg::USER {
        return None;
    }
    let hinted = thread
        .hint(&segment.id)
        .and_then(|hint| hint.notice.clone());
    let notice = hinted.or_else(|| notice_hint(segment, thread.texts))?;
    Some(Message::Notice(NoticeMessage {
        id: segment.id.clone(),
        is_user: false,
        kind: KIND_NOTICE,
        text: notice.text,
        notice: notice.notice,
    }))
}

/// snapshot.ts L354 `isSystemNotice`：有提示或现算判为系统提示的用户段（摘要 `ask` 不取它）。
pub fn is_notice(thread: &Thread<'_>, segment: &Segment) -> bool {
    let hinted = thread
        .hint(&segment.id)
        .is_some_and(|hint| hint.notice.is_some());
    hinted || super::notices::is_system_notice(segment)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_markers_keep_order_and_resolve_mime() {
        let content = "看 <file:a1|报告.PDF|/tmp/报告.PDF> 和 <file:b2|src|/repo/src|directory> 完";
        let markers = file_markers_of(content);
        assert_eq!(markers.len(), 2);
        assert_eq!(markers[0].id, "a1");
        assert_eq!(markers[0].mime, "application/pdf");
        assert_eq!(markers[0].marker, "<file:a1|报告.PDF|/tmp/报告.PDF>");
        assert_eq!(markers[1].path, "/repo/src");
        assert_eq!(markers[1].mime, DIRECTORY_MIME);
        assert!(file_markers_of("<file:x|无扩展名|>")[0].mime == DEFAULT_MIME);
    }
}
