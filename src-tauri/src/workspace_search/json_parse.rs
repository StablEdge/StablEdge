//! 解析 `rg --json` 输出的 `type: "match"` 事件为结构化命中。
//!
//! rg `--json` 逐行输出 `begin` / `match` / `context` / `end` / `summary`
//! 五类事件；本模块只关心 `match`，其余类型忽略（当前 DTO 不携带独立的
//! 上下文行数组，`context` 请求参数只用于夹取传给 rg 的 `--context`，不
//! 在此处组装多行 preview——保持 DTO 精简，后续如需上下文数组可在此扩展）。
//!
//! `rg --json` 解析只有图形版的本地 / 远端 rg 引擎用，只在 `gui` 下编；
//! [`byte_offset_to_char_column`] 还给 SFTP 兜底遍历用，两种构建都编。

#[cfg(feature = "gui")]
use super::constants::PREVIEW_LINE_MAX_CHARS;
#[cfg(feature = "gui")]
use super::types::WorkspaceSearchMatch;
#[cfg(feature = "gui")]
use serde_json::Value;

/// 一条 `match` 事件解析结果：同一行可能有多个 submatch（同一行多次命中）。
#[cfg(feature = "gui")]
pub struct ParsedMatchLine {
    pub path: String,
    pub matches: Vec<WorkspaceSearchMatch>,
}

#[cfg(feature = "gui")]
fn truncate_chars(s: &str, max_chars: usize) -> String {
    if s.chars().count() <= max_chars {
        return s.to_string();
    }
    let mut out: String = s.chars().take(max_chars).collect();
    out.push('\u{2026}');
    out
}

/// 字节偏移 → 1-based 字符列号（供内容检索的所有引擎共用：本地/远端 rg
/// JSON 解析，以及 SFTP 兜底遍历的纯 Rust 行匹配）。
pub fn byte_offset_to_char_column(text: &str, byte_offset: usize) -> u32 {
    let clamped = byte_offset.min(text.len());
    // rg 报告的偏移量应落在字符边界上（匹配跨度永远是合法 UTF-8 片段），
    // 这里仍做防御性夹取以避免因异常输入切片越界 panic。
    let mut boundary = clamped;
    while boundary > 0 && !text.is_char_boundary(boundary) {
        boundary -= 1;
    }
    text[..boundary].chars().count() as u32 + 1
}

/// 解析单行 rg JSON；非 `match` 事件 / 解析失败一律返回 `None`（调用方跳过）。
#[cfg(feature = "gui")]
pub fn parse_match_line(line: &str) -> Option<ParsedMatchLine> {
    let value: Value = serde_json::from_str(line).ok()?;
    if value.get("type")?.as_str()? != "match" {
        return None;
    }
    let data = value.get("data")?;
    let path = data.get("path")?.get("text")?.as_str()?.to_string();
    let line_number = data.get("line_number")?.as_u64()? as u32;
    let raw_line = data.get("lines")?.get("text")?.as_str()?;
    let trimmed_line = raw_line.trim_end_matches(['\n', '\r']);
    let preview = truncate_chars(trimmed_line, PREVIEW_LINE_MAX_CHARS);
    let submatches = data.get("submatches")?.as_array()?;

    let mut matches = Vec::with_capacity(submatches.len());
    for sm in submatches {
        let Some(start) = sm.get("start").and_then(Value::as_u64) else {
            continue;
        };
        let Some(end) = sm.get("end").and_then(Value::as_u64) else {
            continue;
        };
        let Some(match_text) = sm
            .get("match")
            .and_then(|m| m.get("text"))
            .and_then(Value::as_str)
        else {
            continue;
        };
        matches.push(WorkspaceSearchMatch {
            path: path.clone(),
            line: line_number,
            column: byte_offset_to_char_column(trimmed_line, start as usize),
            end_column: byte_offset_to_char_column(trimmed_line, end as usize),
            preview: preview.clone(),
            match_text: match_text.to_string(),
        });
    }
    Some(ParsedMatchLine { path, matches })
}

// 用例都经 `parse_match_line`，跟着它只在 `gui` 下编。
#[cfg(feature = "gui")]
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_single_ascii_match() {
        let line = r#"{"type":"match","data":{"path":{"text":"src/a.rs"},"lines":{"text":"let needle = 1;\n"},"line_number":3,"absolute_offset":10,"submatches":[{"match":{"text":"needle"},"start":4,"end":10}]}}"#;
        let parsed = parse_match_line(line).expect("should parse match event");
        assert_eq!(parsed.path, "src/a.rs");
        assert_eq!(parsed.matches.len(), 1);
        let m = &parsed.matches[0];
        assert_eq!(m.line, 3);
        assert_eq!(m.column, 5);
        assert_eq!(m.end_column, 11);
        assert_eq!(m.match_text, "needle");
        assert_eq!(m.preview, "let needle = 1;");
    }

    #[test]
    fn parses_multibyte_columns_by_char_count_not_bytes() {
        // "你好needle" — 2 CJK chars (3 bytes each) precede the byte offset 6.
        let line = r#"{"type":"match","data":{"path":{"text":"a.txt"},"lines":{"text":"你好needle\n"},"line_number":1,"absolute_offset":0,"submatches":[{"match":{"text":"needle"},"start":6,"end":12}]}}"#;
        let parsed = parse_match_line(line).unwrap();
        let m = &parsed.matches[0];
        assert_eq!(m.column, 3, "2 CJK chars precede the match => column 3");
        assert_eq!(m.end_column, 9);
    }

    #[test]
    fn ignores_non_match_events() {
        let begin = r#"{"type":"begin","data":{"path":{"text":"a.rs"}}}"#;
        assert!(parse_match_line(begin).is_none());
    }

    #[test]
    fn ignores_malformed_json() {
        assert!(parse_match_line("not json").is_none());
    }

    #[test]
    fn truncates_overly_long_preview_lines() {
        let long = "x".repeat(PREVIEW_LINE_MAX_CHARS + 50);
        let line = format!(
            r#"{{"type":"match","data":{{"path":{{"text":"a"}},"lines":{{"text":"{long}\n"}},"line_number":1,"absolute_offset":0,"submatches":[{{"match":{{"text":"x"}},"start":0,"end":1}}]}}}}"#
        );
        let parsed = parse_match_line(&line).unwrap();
        assert_eq!(
            parsed.matches[0].preview.chars().count(),
            PREVIEW_LINE_MAX_CHARS + 1
        );
    }

    #[test]
    fn multiple_submatches_on_one_line_produce_multiple_matches() {
        let line = r#"{"type":"match","data":{"path":{"text":"a"},"lines":{"text":"aa\n"},"line_number":1,"absolute_offset":0,"submatches":[{"match":{"text":"a"},"start":0,"end":1},{"match":{"text":"a"},"start":1,"end":2}]}}"#;
        let parsed = parse_match_line(line).unwrap();
        assert_eq!(parsed.matches.len(), 2);
    }
}
