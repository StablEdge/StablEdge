//! `message.send` 的正文拼装（纯函数）：基本校验（bridgeSend.ts `parseSend`）、引用标记
//! （bridgeQuote.ts）、附件标记与占位符（messageAttachments.ts `placeFiles`、fileMarker.ts）、
//! 正文里点名的技能（bridgeCapabilities.ts `skillsIn` 的取名部分）。
use std::collections::HashSet;
use std::sync::OnceLock;

use regex::Regex;
use serde_json::Value;

use super::ack::{code, Fail};

/// 手机发来的一条消息正文上限（UTF-16 码元，bridgeSend.ts `MAX_SEND_CHARS`）。
pub(super) const MAX_SEND_CHARS: usize = 20_000;
/// 一条消息最多引用几个对话（bridgeQuote.ts `MAX_QUOTES`）。
const MAX_QUOTES: usize = 3;
/// 引用标记里的标题上限（contextReference.ts `CONTEXT_REF_TITLE_MAX_CHARS`）。
const TITLE_MAX_CHARS: usize = 120;
/// 手机写在正文里的附件占位符 `<file:{id}>`（messageAttachments.ts `PLACEHOLDER_RE`）。
const PLACEHOLDER: &str = r"<file:([^|<>\s]+)>";
/// 桌面 chip 的存储格式 `#name`（bridgeCapabilities.ts `SKILL_TOKEN_RE`，`\w` 按 JS 只认 ASCII）。
const SKILL_TOKEN: &str = r"(?:^|\s)#([A-Za-z0-9_.-]+)";
/// 模型图片附件扩展名 → media type（modelImageMedia.ts `IMAGE_MEDIA_TYPE_BY_EXT`）。
const IMAGE_MEDIA_TYPES: &[(&str, &str)] = &[
    ("png", "image/png"),
    ("jpg", "image/jpeg"),
    ("jpeg", "image/jpeg"),
    ("gif", "image/gif"),
    ("webp", "image/webp"),
    ("bmp", "image/bmp"),
];
const FALLBACK_IMAGE_MEDIA_TYPE: &str = "image/png";

fn regex(cell: &'static OnceLock<Regex>, pattern: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(pattern).expect("compose pattern is valid"))
}

pub(super) fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

/// 校验过的 `message.send`。
#[derive(Debug, Clone, PartialEq)]
pub(super) struct Parsed {
    pub(super) text: String,
    pub(super) client_id: String,
    /// 引用标记（多个用空格连成一行），没有为空串。
    pub(super) quote: String,
    pub(super) quotes: usize,
    pub(super) has_files: bool,
}

fn str_of(value: Option<&Value>) -> &str {
    value.and_then(Value::as_str).unwrap_or("")
}

/// bridgeSend.ts `parseSend`。`title_of` 查对话标题，对话不存在为 `None`。
pub(super) fn parse_send(
    body: &Value,
    title_of: impl Fn(&str) -> Option<String>,
) -> Result<Parsed, Fail> {
    let text = str_of(body.get("text")).trim().to_owned();
    let client_id = str_of(body.get("client_msg_id")).to_owned();
    let Some((quote, quotes)) = quote_markers(body, title_of) else {
        return Err(Fail::new(code::NOT_FOUND, "quoted conversation not found"));
    };
    let has_files = body
        .get("attachments")
        .and_then(Value::as_array)
        .is_some_and(|list| !list.is_empty());
    let empty = text.is_empty() && !has_files && quote.is_empty();
    if empty || client_id.is_empty() || utf16_len(&text) > MAX_SEND_CHARS {
        return Err(Fail::new(code::BAD_REQUEST, ""));
    }
    Ok(Parsed {
        text,
        client_id,
        quote,
        quotes,
        has_files,
    })
}

/// contextReference.ts `sanitizeMarkerField`。
fn sanitize(value: &str) -> String {
    let replaced = value.replace(['<', '>'], "_");
    replaced.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// contextReference.ts `clampMarkerTitle`。
fn clamp_title(title: &str) -> String {
    let clean = sanitize(title);
    if clean.chars().count() > TITLE_MAX_CHARS {
        let head: String = clean.chars().take(TITLE_MAX_CHARS).collect();
        return format!("{head}…");
    }
    clean
}

/// 与侧栏「引用到新对话」同一个正文标记 `<conversation:["标题","id"]>`。
pub(super) fn quote_marker(title: &str, thread_id: &str) -> String {
    let target = sanitize(thread_id);
    let shown = Some(clamp_title(title))
        .filter(|title| !title.is_empty())
        .unwrap_or_else(|| target.clone());
    let fields = serde_json::to_string(&[shown, target]).unwrap_or_default();
    format!("<conversation:{fields}>")
}

/// bridgeQuote.ts `quoteMarkers`：任一个对话不存在为 `None`。
fn quote_markers(
    body: &Value,
    title_of: impl Fn(&str) -> Option<String>,
) -> Option<(String, usize)> {
    let raw: Vec<&Value> = match body.get("quote_conversation_ids").and_then(Value::as_array) {
        Some(list) => list.iter().collect(),
        None => body.get("quote_conversation_id").into_iter().collect(),
    };
    let mut seen = HashSet::new();
    let ids: Vec<&str> = raw
        .into_iter()
        .filter_map(Value::as_str)
        .filter(|id| !id.is_empty() && seen.insert(*id))
        .take(MAX_QUOTES)
        .collect();
    let mut markers = Vec::new();
    for id in ids {
        let title = title_of(id)?;
        markers.push(quote_marker(&title, id));
    }
    let count = markers.len();
    Some((markers.join(" "), count))
}

/// fileMarker.ts `serializeFileMarker`（不是目录）。
pub(super) fn file_marker(id: &str, name: &str, path: &str) -> String {
    format!("<file:{id}|{name}|{path}>")
}

/// modelImageMedia.ts `imageMediaTypeOfName`。
pub(super) fn image_media_type(name: &str) -> &'static str {
    let ext = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    IMAGE_MEDIA_TYPES
        .iter()
        .find(|(known, _)| *known == ext)
        .map_or(FALLBACK_IMAGE_MEDIA_TYPE, |(_, media)| *media)
}

/// messageAttachments.ts `placeFiles`：占位符原地换成标记（同一个只用一次），不认识的删掉；
/// `leading` 里正文没用到的放开头一行。
pub(super) fn place_files(text: &str, known: &[(String, String)], leading: &[String]) -> String {
    static RE: OnceLock<Regex> = OnceLock::new();
    let mut used: Vec<String> = Vec::new();
    let body = regex(&RE, PLACEHOLDER).replace_all(text, |caps: &regex::Captures<'_>| {
        let marker = known
            .iter()
            .find(|(id, _)| id == &caps[1])
            .map(|(_, marker)| marker.clone());
        match marker {
            Some(marker) if !used.contains(&marker) => {
                used.push(marker.clone());
                marker
            }
            _ => String::new(),
        }
    });
    let head: Vec<&str> = leading
        .iter()
        .filter(|marker| !marker.is_empty() && !used.contains(marker))
        .map(String::as_str)
        .collect();
    let head = head.join(" ");
    let rest = body.trim();
    match (head.is_empty(), rest.is_empty()) {
        (false, false) => format!("{head}\n{rest}"),
        (false, true) => head,
        _ => rest.to_owned(),
    }
}

/// 这一轮点名的技能名：`picked`（手机从清单里选的）加正文里的 `#名字`，按顺序去重；
/// 调用方再按宿主当前启用的技能过滤。
pub(super) fn named_skills(text: &str, picked: Option<&Value>) -> Vec<String> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let listed = picked
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str);
    let tokens = regex(&RE, SKILL_TOKEN)
        .captures_iter(text)
        .filter_map(|caps| caps.get(1).map(|m| m.as_str()));
    let mut out: Vec<String> = Vec::new();
    for name in listed.chain(tokens) {
        if !out.iter().any(|known| known == name) {
            out.push(name.to_owned());
        }
    }
    out
}

#[cfg(test)]
#[path = "compose_tests.rs"]
mod tests;
