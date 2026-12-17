//! 工具条目的标题 / 探索 / 交付物（processItems.ts `toolTitle` / `toolItem`），宿主侧不靠前端算：
//! 显示名查 entities/tool-label（`toolLabelId` + common 文案），读文件 / 搜索 / 对话三类专用摘要照
//! ToolCallCards.tsx `buildReadSummary`、compact-tools/searchSummary.ts、toolCallLabels.ts
//! `buildConversationSummary`。

use super::budget::{clip_code_points, collapse_space, js_number_parse, js_number_text, js_trim};
use super::tool_input::{extract_json_number, extract_json_string};
use super::tool_kinds::{is_deliverable, is_exploration_call};
use super::tool_label::{TOOL_LABEL_ALIASES, TOOL_LABEL_IDS, TOOL_LABEL_KEY_PREFIX};
use super::types::{ToolHint, TOOL_TITLE_CHARS};
use super::Texts;

const ACTION_KEY: &str = "action";
const ACTION_NAME_KEY: &str = "action_name";
const PATH_KEY: &str = "path";
const OFFSET_KEY: &str = "offset";
const LIMIT_KEY: &str = "limit";
const QUERY_KEY: &str = "query";
const PATTERN_KEY: &str = "pattern";
const GLOB_KEY: &str = "glob";
const MODE_KEY: &str = "mode";
const TITLE_KEY: &str = "title";
const THREAD_ID_KEY: &str = "thread_id";
const MODE_FILES: &str = "files";
const ACTION_SEARCH: &str = "search";
const ACTION_READ: &str = "read";
const ACTION_READ_CONTENT: &str = "read_content";
const TOOL_READ: &str = "read";
const TOOL_GREP: &str = "grep";
const TOOL_TEXT_FILE: &str = "text_file";
const TOOL_OFFICE: &str = "office";
const TOOL_CONVERSATION: &str = "conversation";
/// `toolTitle` 通用分支依次取的对象键。
const DETAIL_KEYS: &[&str] = &[
    "command",
    "query",
    "pattern",
    "url",
    "path",
    "skill_name",
    "title",
];
/// chat 文案键。
const GENERIC_ACTION_KEY: &str = "tool.genericAction";
const UNKNOWN_FILE_KEY: &str = "tool.unknownFile";
const FILES_ONLY_KEY: &str = "tool.search.filesOnly";
/// 标题里「动作 · 对象」与搜索摘要各段之间（`SEARCH_DETAIL_SEPARATOR`）。
const TITLE_JOINER: &str = " · ";
const ID_ACTION_SEPARATOR: char = '.';
/// 读文件摘要 `文件名 Lx-y`。
const READ_LINE_MARK: &str = " L";
const READ_RANGE_JOINER: &str = "-";
const OUTPUT_LINE_NUMBER_END: char = '|';
const LINE_FEED: char = '\n';
/// searchSummary.ts：显示用分隔符、工作区外只留几级、等同工作区根的写法。
const DISPLAY_PATH_SEPARATOR: &str = "/";
const SEARCH_SCOPE_TAIL_SEGMENTS: usize = 2;
const WORKSPACE_ROOT_ALIASES: &[&str] = &["", "."];
const BACKSLASH: char = '\\';
const SLASH: char = '/';
const DRIVE_COLON: u8 = b':';
/// `C:` 的字节数。
const DRIVE_PREFIX_LEN: usize = 2;
/// `\\server\share` 的开头。
const UNC_PREFIX: &str = r"\\";

/// toolLabel.ts `toolLabelId`：先按旧名折算，带 action 时优先「工具.action」。
pub fn tool_label_id(name: &str, action: &str) -> Option<String> {
    let alias = TOOL_LABEL_ALIASES.iter().find(|(old, _)| *old == name);
    let base = alias.map_or(name, |(_, id)| *id);
    if !action.is_empty() && !base.contains(ID_ACTION_SEPARATOR) {
        let with_action = format!("{base}{ID_ACTION_SEPARATOR}{action}");
        if TOOL_LABEL_IDS.contains(&with_action.as_str()) {
            return Some(with_action);
        }
    }
    TOOL_LABEL_IDS.contains(&base).then(|| base.to_owned())
}

/// ToolCallCards.tsx `baseName`：按 `\` 或 `/` 切的最后一段，空时用原串。
fn base_name(path: &str) -> &str {
    match path.rsplit([BACKSLASH, SLASH]).next() {
        Some(last) if !last.is_empty() => last,
        _ => path,
    }
}

/// ToolCallCards.tsx `parseOutputLineRange`：输出里 `^(\d+)\|` 行的首尾行号（溢出成 Infinity 的跳过）。
fn output_line_range(output: &str) -> Option<(f64, f64)> {
    let numbers = output.split(LINE_FEED).filter_map(|line| {
        let (digits, _) = line.split_once(OUTPUT_LINE_NUMBER_END)?;
        let is_number = !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit());
        Some(js_number_parse(digits)).filter(|n| is_number && n.is_finite())
    });
    numbers.fold(None, |range, n| match range {
        None => Some((n, n)),
        Some((start, _)) => Some((start, n)),
    })
}

/// ToolCallCards.tsx `buildReadSummary(...).label`：`文件名 Lx-y`（offset 是 0 基，展示按 1 基）。
fn read_summary(input: &str, output: Option<&str>, texts: Texts) -> String {
    let path = extract_json_string(input, PATH_KEY);
    let name = base_name(&path);
    let offset = extract_json_number(input, OFFSET_KEY).unwrap_or(0.0);
    let limit = extract_json_number(input, LIMIT_KEY).unwrap_or(0.0);
    let fallback_start = offset + 1.0;
    let fallback_end = if limit > 0.0 {
        offset + limit
    } else {
        fallback_start
    };
    let range = output
        .filter(|text| !text.is_empty())
        .and_then(output_line_range);
    let (start, end) = range.unwrap_or((fallback_start, fallback_end));
    let file = if name.is_empty() {
        texts.chat(UNKNOWN_FILE_KEY, &[]).unwrap_or_default()
    } else {
        name.to_owned()
    };
    let (start, end) = (js_number_text(start), js_number_text(end));
    format!("{file}{READ_LINE_MARK}{start}{READ_RANGE_JOINER}{end}")
}

/// searchSummary.ts `trimSeparators`。
fn trim_separators(path: &str) -> &str {
    path.trim_end_matches([BACKSLASH, SLASH])
}

/// searchSummary.ts `splitSegments`。
fn split_segments(path: &str) -> Vec<&str> {
    path.split([BACKSLASH, SLASH])
        .filter(|segment| !segment.is_empty())
        .collect()
}

/// `^[a-zA-Z]:`。
fn has_drive(path: &str) -> bool {
    match path.as_bytes() {
        [letter, colon, ..] => letter.is_ascii_alphabetic() && *colon == DRIVE_COLON,
        _ => false,
    }
}

/// searchSummary.ts `isAbsolute`：`^([a-zA-Z]:[\\/]|\\\\|\/)`。
fn is_absolute(path: &str) -> bool {
    let drive_root = has_drive(path) && path[DRIVE_PREFIX_LEN..].starts_with([BACKSLASH, SLASH]);
    drive_root || path.starts_with(UNC_PREFIX) || path.starts_with(SLASH)
}

/// searchSummary.ts `pathKey`：统一分隔符，盘符路径不分大小写。
fn path_key(path: &str) -> String {
    let unified = trim_separators(path).replace(BACKSLASH, DISPLAY_PATH_SEPARATOR);
    if has_drive(&unified) {
        unified.to_lowercase()
    } else {
        unified
    }
}

/// searchSummary.ts `displayScopePath`：工作区内转相对路径，工作区外只留最后两级，相对路径原样。
pub fn display_scope_path(path: &str, workspace_root: Option<&str>) -> String {
    let raw = trim_separators(js_trim(path));
    if WORKSPACE_ROOT_ALIASES.contains(&raw) {
        return String::new();
    }
    let segments = split_segments(raw);
    if !is_absolute(raw) {
        return segments.join(DISPLAY_PATH_SEPARATOR);
    }
    if let Some(root) = workspace_root.filter(|root| !root.is_empty()) {
        let root_key = path_key(root);
        let key = path_key(raw);
        if key == root_key {
            return String::new();
        }
        if key.starts_with(&format!("{root_key}{DISPLAY_PATH_SEPARATOR}")) {
            let skip = split_segments(root).len();
            return segments
                .get(skip..)
                .unwrap_or_default()
                .join(DISPLAY_PATH_SEPARATOR);
        }
    }
    let tail = segments.len().saturating_sub(SEARCH_SCOPE_TAIL_SEGMENTS);
    segments[tail..].join(DISPLAY_PATH_SEPARATOR)
}

/// searchSummary.ts `buildSearchSummary` + `searchDetailText`：搜索词 · 范围 · glob · 仅文件名。
fn search_summary(input: &str, texts: Texts, workspace_root: Option<&str>) -> String {
    let query = extract_json_string(input, QUERY_KEY);
    let query = if query.is_empty() {
        extract_json_string(input, PATTERN_KEY)
    } else {
        query
    };
    let scope = display_scope_path(&extract_json_string(input, PATH_KEY), workspace_root);
    let files_only = if extract_json_string(input, MODE_KEY) == MODE_FILES {
        texts.chat(FILES_ONLY_KEY, &[]).unwrap_or_default()
    } else {
        String::new()
    };
    let glob = extract_json_string(input, GLOB_KEY);
    let parts = [query, scope, glob, files_only];
    let kept: Vec<String> = parts.into_iter().filter(|part| !part.is_empty()).collect();
    kept.join(TITLE_JOINER)
}

/// toolCallLabels.ts `buildConversationSummary`：搜索取检索词，其余取结果里的标题或入参的对话 id。
fn conversation_summary(input: &str, output: Option<&str>) -> String {
    if extract_json_string(input, ACTION_KEY) == ACTION_SEARCH {
        return extract_json_string(input, QUERY_KEY);
    }
    let title = output.map_or_else(String::new, |output| extract_json_string(output, TITLE_KEY));
    if title.is_empty() {
        extract_json_string(input, THREAD_ID_KEY)
    } else {
        title
    }
}

/// processItems.ts `toolTitle` 的对象部分。
fn detail_of(
    name: &str,
    input: &str,
    output: Option<&str>,
    texts: Texts,
    workspace_root: Option<&str>,
) -> String {
    let action = extract_json_string(input, ACTION_KEY);
    let is_read = name == TOOL_READ
        || (name == TOOL_TEXT_FILE && action == ACTION_READ)
        || (name == TOOL_OFFICE && action == ACTION_READ_CONTENT);
    // exploreGroup.ts `fileExploreKind(...) === "search"`。
    let is_search = name == TOOL_GREP || (name == TOOL_TEXT_FILE && action == ACTION_SEARCH);
    if is_read {
        return read_summary(input, output, texts);
    }
    if is_search {
        return search_summary(input, texts, workspace_root);
    }
    if name == TOOL_CONVERSATION {
        return conversation_summary(input, output);
    }
    let found = DETAIL_KEYS
        .iter()
        .map(|key| extract_json_string(input, key))
        .find(|text| !text.is_empty());
    found.unwrap_or_default()
}

/// processItems.ts `toolTitle`：`动作名 · 对象` 压成一行，最多 `TOOL_TITLE_CHARS` 个码点。
/// 动作名依次取 `action_name`、工具显示名、通用标题、工具名。
pub fn tool_title(
    name: &str,
    input: &str,
    output: Option<&str>,
    texts: Texts,
    workspace_root: Option<&str>,
) -> String {
    let action = extract_json_string(input, ACTION_KEY);
    let label = Some(extract_json_string(input, ACTION_NAME_KEY))
        .filter(|label| !label.is_empty())
        .or_else(|| {
            let id = tool_label_id(name, &action)?;
            texts.common(&format!("{TOOL_LABEL_KEY_PREFIX}{id}"))
        })
        .or_else(|| texts.chat(GENERIC_ACTION_KEY, &[]))
        .unwrap_or_else(|| name.to_owned());
    let detail = detail_of(name, input, output, texts, workspace_root);
    let line = if !detail.is_empty() && detail != label {
        format!("{label}{TITLE_JOINER}{detail}")
    } else {
        label
    };
    // `oneLine`（空白压成一个空格再去首尾）+ `clipChars`（超过上限取前 `max - 1` 个码点补「…」）。
    clip_code_points(&collapse_space(&line), TOOL_TITLE_CHARS)
}

/// 一次工具调用的呈现提示（宿主侧取数口）：标题、探索、交付物，与 processItems.ts `toolItem` 同一套规则。
/// `output` 是结果段原文（还没结果时 `None`），`workspace_root` 是当前项目根（`currentWorkspaceRoot`）。
pub fn tool_hint(
    name: &str,
    input: &str,
    output: Option<&str>,
    texts: Texts,
    workspace_root: Option<&str>,
) -> ToolHint {
    ToolHint {
        title: tool_title(name, input, output, texts, workspace_root),
        explore: is_exploration_call(name, input),
        deliverable: is_deliverable(name, input),
    }
}
