//! 手机审批卡里记忆写入与知识库 / 云盘写入两类（src/features/mobile-companion/bridgeApprovalParts.ts
//! L104 `memoryPart`、L121 `knowledgeText`、L151 `knowledgePart`）；载荷照抄
//! chatCards/memoryApprovalPayload.ts、knowledge-tool/knowledgeApprovalPayload.ts 与 driveApprovalPayload.ts。

use serde_json::{Map, Value};

use super::approval_kit::{strings, Card, DiffBuilder, Part, LIMIT_DETAIL, LIMIT_TARGET};
use super::budget::{js_number_text, js_trim, str_of};

/// memoryApprovalPayload.ts L7 `MEMORY_WRITE_ACTIONS`。
const MEMORY_WRITE_ACTIONS: &[&str] = &["append", "update", "forget"];
const MEMORY_SCOPES: &[&str] = &["user", "project", "thread"];
const MEMORY_KINDS: &[&str] = &["deep", "experience"];
const KNOWLEDGE_UPDATE: &str = "update";
const KNOWLEDGE_RENAME: &str = "rename";
const DRIVE_MKDIR: &str = "drive_mkdir";
const DRIVE_UPLOAD: &str = "drive_upload";
const DRIVE_REPLACE: &str = "drive_replace";
const DRIVE_FAVORITE: &str = "drive_favorite";
const ARROW: &str = " → ";
const PATH_JOINER: &str = "/";
const LINE: &str = "\n";
const UNKNOWN_SIZE: &str = "?";
const FAVORITED: &str = "★";
const NOT_FAVORITED: &str = "☆";

/// `[...].filter(Boolean).join(joiner)`。
pub fn join_present(parts: &[&str], joiner: &str) -> String {
    let present: Vec<&str> = parts.iter().copied().filter(|p| !p.is_empty()).collect();
    present.join(joiner)
}

/// `input[key] === true`。
pub fn flag(input: &Map<String, Value>, key: &str) -> bool {
    input.get(key) == Some(&Value::Bool(true))
}

/// L104 `memoryPart`（载荷见 memoryApprovalPayload.ts L40 `parseMemoryApproval`）。
pub fn memory_part(tool: &str, input: &Map<String, Value>, card: &mut Card) -> Option<Part> {
    let action = input.get("action").and_then(Value::as_str)?;
    let counted = input.get("text_chars").is_some_and(Value::is_number);
    if tool != "memory" || !MEMORY_WRITE_ACTIONS.contains(&action) || !counted {
        return None;
    }
    let pick = |key: &str, allowed: &[&str]| {
        let value = str_of(input.get(key));
        allowed.contains(&value).then_some(value)
    };
    let (kind, current) = (
        pick("kind", MEMORY_KINDS),
        pick("current_kind", MEMORY_KINDS),
    );
    let kind = match (current, kind) {
        (Some(current), Some(kind)) if current != kind => format!("{current}→{kind}"),
        _ => kind.or(current).unwrap_or_default().to_owned(),
    };
    let title = Some(js_trim(str_of(input.get("title")))).filter(|title| !title.is_empty());
    let title = title.unwrap_or_else(|| js_trim(str_of(input.get("current_title"))));
    let scope = pick("scope", MEMORY_SCOPES).unwrap_or_default();
    let target = join_present(&[scope, &kind, title], PATH_JOINER);
    if flag(input, "summary_truncated") {
        card.truncated = true;
    }
    let tags: Vec<String> = strings(input.get("tags"))
        .iter()
        .map(|tag| format!("#{tag}"))
        .collect();
    let mut detail = str_of(input.get("summary")).to_owned();
    if !tags.is_empty() {
        detail = format!("{detail}{LINE}{}", tags.join(" "));
    }
    let mut part = Part::new("memory");
    if !target.is_empty() {
        part.target = card.line(&target, LIMIT_TARGET);
    }
    part.detail = card.text(&detail, LIMIT_DETAIL);
    Some(part)
}

/// knowledgeApprovalPayload.ts `count` / driveApprovalPayload.ts `size`：有限非负数，否则 `None`。
fn non_negative(input: &Map<String, Value>, key: &str) -> Option<String> {
    let number = input
        .get(key)
        .and_then(Value::as_f64)
        .filter(|n| *n >= 0.0)?;
    Some(js_number_text(number))
}

fn byte_size(size: Option<String>) -> String {
    format!("{} B", size.as_deref().unwrap_or(UNKNOWN_SIZE))
}

/// L121 `knowledgeText`：(target, detail)；载荷认不出为 `None`（parseKnowledgeApproval 返回 null）。
fn knowledge_text(input: &Map<String, Value>) -> Option<(String, String)> {
    let text = |key: &str| str_of(input.get(key));
    let count = |key: &str| non_negative(input, key).unwrap_or_else(|| "0".to_owned());
    let pair = |target: String, detail: String| Some((target, detail));
    match text("action") {
        DRIVE_MKDIR => {
            let target = join_present(&[text("parent_name"), text("name")], PATH_JOINER);
            pair(target, String::new())
        }
        DRIVE_UPLOAD => {
            let size = non_negative(input, "size_bytes");
            let size = size.map_or(String::new(), |size| byte_size(Some(size)));
            let target = join_present(&[text("parent_name"), text("file_name")], PATH_JOINER);
            pair(target, join_present(&[text("local_path"), &size], LINE))
        }
        DRIVE_REPLACE => {
            let old = non_negative(input, "old_size_bytes");
            let new = non_negative(input, "new_size_bytes");
            let sizes = if old.is_none() && new.is_none() {
                String::new()
            } else {
                format!("{}{ARROW}{}", byte_size(old), byte_size(new))
            };
            let detail = join_present(&[text("local_path"), &sizes], LINE);
            pair(text("name").to_owned(), detail)
        }
        DRIVE_FAVORITE => {
            let on = input.get("favorited").and_then(Value::as_bool)?;
            let star = if on { FAVORITED } else { NOT_FAVORITED };
            pair(text("name").to_owned(), star.to_owned())
        }
        KNOWLEDGE_RENAME if input.get("new_name").is_some_and(Value::is_string) => {
            let target = format!("{}{ARROW}{}", text("old_name"), text("new_name"));
            pair(target, String::new())
        }
        KNOWLEDGE_UPDATE if input.get("hunks").is_some_and(Value::is_array) => {
            let detail = format!("{}{ARROW}{}", count("before_chars"), count("after_chars"));
            pair(text("name").to_owned(), detail)
        }
        _ => None,
    }
}

/// L151 `knowledgePart`：改文档时附差异（被截断的段、省略了段都标 partial）。
pub fn knowledge_part(tool: &str, input: &Map<String, Value>, card: &mut Card) -> Option<Part> {
    if tool != "knowledge" {
        return None;
    }
    let (target, detail) = knowledge_text(input)?;
    let mut part = Part::new("knowledge");
    if str_of(input.get("action")) == KNOWLEDGE_UPDATE {
        let mut builder = DiffBuilder::default();
        let hunks = input
            .get("hunks")
            .and_then(Value::as_array)
            .into_iter()
            .flatten();
        let empty = Map::new();
        // knowledgeApprovalPayload.ts L48 `parseHunk`：对象（含数组）才算一段。
        for hunk in hunks.filter(|hunk| hunk.is_object() || hunk.is_array()) {
            let hunk = hunk.as_object().unwrap_or(&empty);
            builder.gap();
            builder.replace(str_of(hunk.get("before")), str_of(hunk.get("after")));
            builder.partial |= flag(hunk, "before_truncated") || flag(hunk, "after_truncated");
        }
        let omitted = input.get("omitted_hunks").and_then(Value::as_f64);
        builder.partial |= omitted.is_some_and(|n| n > 0.0);
        part.diff = builder.build(card);
    }
    if !target.is_empty() {
        part.target = card.line(&target, LIMIT_TARGET);
    }
    if !detail.is_empty() {
        part.detail = card.text(&detail, LIMIT_DETAIL);
    }
    Some(part)
}
