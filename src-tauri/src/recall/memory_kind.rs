//! 长期记忆分层：深刻 / 经验两种记忆的长度、额度、标题与短编号规则。

use rusqlite::{params, Connection};

use super::generated_memory_contract::{
    MemoryKind, MemoryScope, MEMORY_DEEP_MAX_CHARS, MEMORY_DEEP_MAX_ENTRIES_PER_SCOPE,
    MEMORY_DEEP_MAX_TOTAL_CHARS_PER_SCOPE, MEMORY_EXPERIENCE_MAX_CHARS, MEMORY_SHORT_ID_LEN,
    MEMORY_TITLE_MAX_CHARS,
};
use super::memory::{db_error, scope_text};
use crate::storage::db::constants::TABLE_MEMORY_ENTRY;

pub const MEMORY_KIND_DEEP: &str = "deep";
pub const MEMORY_KIND_EXPERIENCE: &str = "experience";

const FALLBACK_TITLE: &str = "未命名经验";
const SENTENCE_ENDS: [char; 5] = ['。', '！', '？', '!', '?'];

pub fn kind_text(kind: MemoryKind) -> &'static str {
    match kind {
        MemoryKind::Deep => MEMORY_KIND_DEEP,
        MemoryKind::Experience => MEMORY_KIND_EXPERIENCE,
    }
}

pub fn parse_kind(value: &str) -> Result<MemoryKind, String> {
    match value {
        MEMORY_KIND_DEEP => Ok(MemoryKind::Deep),
        MEMORY_KIND_EXPERIENCE => Ok(MemoryKind::Experience),
        other => Err(format!(
            "MEMORY_KIND_INVALID: kind must be deep or experience, got {other}"
        )),
    }
}

/// 按种类校验正文长度与标题，返回要落库的标题（深刻记忆为空）。
pub(super) fn validate_kind_fields(
    kind: MemoryKind,
    title: Option<&str>,
    text: &str,
) -> Result<String, String> {
    let chars = char_count(text);
    match kind {
        MemoryKind::Deep => {
            if chars > MEMORY_DEEP_MAX_CHARS {
                return Err(format!(
                    "MEMORY_DEEP_TOO_LONG: deep memory must be at most \
                     {MEMORY_DEEP_MAX_CHARS} characters, got {chars}"
                ));
            }
            Ok(String::new())
        }
        MemoryKind::Experience => {
            if chars > MEMORY_EXPERIENCE_MAX_CHARS {
                return Err(format!(
                    "MEMORY_EXPERIENCE_TOO_LONG: experience memory must be at most \
                     {MEMORY_EXPERIENCE_MAX_CHARS} characters, got {chars}"
                ));
            }
            let title = title.map(str::trim).unwrap_or_default();
            if title.is_empty() {
                return Err("MEMORY_TITLE_REQUIRED: experience memory requires a title".into());
            }
            let title_chars = char_count(title);
            if title_chars > MEMORY_TITLE_MAX_CHARS {
                return Err(format!(
                    "MEMORY_TITLE_TOO_LONG: title must be at most \
                     {MEMORY_TITLE_MAX_CHARS} characters, got {title_chars}"
                ));
            }
            Ok(title.to_string())
        }
    }
}

/// 在写事务内校验同一范围的深刻记忆额度；`exclude_id` 是正在修改的那一条。
pub(super) fn ensure_deep_budget(
    conn: &Connection,
    scope: MemoryScope,
    workspace_uuid: Option<&str>,
    exclude_id: Option<&str>,
    text: &str,
) -> Result<(), String> {
    let mut stmt = conn
        .prepare(&format!(
            "SELECT text FROM {TABLE_MEMORY_ENTRY} WHERE scope=?1 AND workspace_uuid IS ?2 \
             AND kind='{MEMORY_KIND_DEEP}' AND deleted_at IS NULL AND id IS NOT ?3"
        ))
        .map_err(db_error)?;
    let texts = stmt
        .query_map(
            params![scope_text(scope), workspace_uuid, exclude_id],
            |row| row.get::<_, String>(0),
        )
        .map_err(db_error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_error)?;
    let entries = texts.len();
    let chars: usize = texts.iter().map(|text| char_count(text)).sum();
    let adding = char_count(text);
    if entries + 1 > MEMORY_DEEP_MAX_ENTRIES_PER_SCOPE
        || chars + adding > MEMORY_DEEP_MAX_TOTAL_CHARS_PER_SCOPE
    {
        return Err(format!(
            "MEMORY_DEEP_BUDGET_EXCEEDED: scope uses {entries}/{MEMORY_DEEP_MAX_ENTRIES_PER_SCOPE} \
             entries and {chars}/{MEMORY_DEEP_MAX_TOTAL_CHARS_PER_SCOPE} characters; \
             this entry needs {adding} more characters"
        ));
    }
    Ok(())
}

/// 按正文第一行或第一句生成经验标题，去掉行首 Markdown 标记，最多 [`MEMORY_TITLE_MAX_CHARS`] 字。
pub fn derive_title(text: &str) -> String {
    let line = text
        .lines()
        .map(strip_markdown)
        .find(|line| !line.is_empty())
        .unwrap_or_default();
    let sentence = first_sentence(&line).trim();
    let title: String = sentence.chars().take(MEMORY_TITLE_MAX_CHARS).collect();
    let title = title.trim();
    if title.is_empty() {
        FALLBACK_TITLE.to_string()
    } else {
        title.to_string()
    }
}

/// 经验目录与 `get` 使用的短编号：`id` 去掉 `mem-` 前缀后的前 [`MEMORY_SHORT_ID_LEN`] 位。
pub fn short_id(id: &str) -> String {
    id.strip_prefix("mem-")
        .unwrap_or(id)
        .chars()
        .take(MEMORY_SHORT_ID_LEN)
        .collect()
}

pub fn char_count(text: &str) -> usize {
    text.chars().count()
}

fn strip_markdown(line: &str) -> String {
    let mut rest = line.trim();
    loop {
        let before = rest;
        rest = rest.trim_start_matches(['#', '>']).trim_start();
        for marker in ["- [ ] ", "- [x] ", "- [X] ", "- ", "* ", "+ "] {
            if let Some(stripped) = rest.strip_prefix(marker) {
                rest = stripped.trim_start();
            }
        }
        rest = strip_ordered_marker(rest);
        if rest == before {
            break;
        }
    }
    if rest
        .chars()
        .all(|ch| matches!(ch, '-' | '*' | '+' | '>' | '#' | '=' | '_'))
    {
        return String::new();
    }
    rest.replace("**", "").replace("__", "").replace('`', "")
}

fn strip_ordered_marker(line: &str) -> &str {
    let digits = line.chars().take_while(char::is_ascii_digit).count();
    if digits == 0 {
        return line;
    }
    let after = &line[digits..];
    after
        .strip_prefix(". ")
        .or_else(|| after.strip_prefix(") "))
        .or_else(|| after.strip_prefix('、'))
        .map_or(line, str::trim_start)
}

fn first_sentence(line: &str) -> &str {
    let mut end = line.len();
    for (index, ch) in line.char_indices() {
        if SENTENCE_ENDS.contains(&ch) {
            end = index;
            break;
        }
        if ch == '.' && line[index + 1..].starts_with(' ') {
            end = index;
            break;
        }
    }
    &line[..end]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn title_uses_first_line_without_markdown_markers() {
        assert_eq!(
            derive_title("\n## **poster-agent** 多画板踩坑\n正文"),
            "poster-agent 多画板踩坑"
        );
        assert_eq!(derive_title("> - [x] 1. `扣图`流程"), "扣图流程");
        assert_eq!(derive_title("2、插件错误回传"), "插件错误回传");
    }

    #[test]
    fn title_stops_at_first_sentence_and_caps_length() {
        assert_eq!(derive_title("生图计价规则。按张计费"), "生图计价规则");
        assert_eq!(derive_title("Use v1.2 first. Then retry"), "Use v1.2 first");
        let long = "字".repeat(50);
        assert_eq!(char_count(&derive_title(&long)), MEMORY_TITLE_MAX_CHARS);
    }

    #[test]
    fn title_falls_back_when_text_has_only_markers() {
        assert_eq!(derive_title("###\n- "), FALLBACK_TITLE);
    }

    #[test]
    fn short_id_drops_prefix() {
        assert_eq!(
            short_id("mem-a1b2c3d4-0000-4000-8000-000000000000"),
            "a1b2c3d4"
        );
        assert_eq!(short_id("legacy"), "legacy");
    }
}
