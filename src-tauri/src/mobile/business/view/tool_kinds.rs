//! 工具分类（纯规则，不依赖文案）：
//! - 探索：components/Chat/explorationToolPart.ts `isExplorationToolPart`（单条调用）；
//! - 交付物：chatCards/toolImages.ts `isImageGenerationToolCall` / `isScreenshotToolCall`；
//! - 输出判失败：tool-output/toolOutputDisplay.ts `isFailedToolOutput`（含 toolOutputJson.ts）；
//! - 产出物出图：tool-output/outputImagePaths.ts `extractOutputImagePaths`。

use std::sync::OnceLock;

use regex::Regex;
use serde_json::Value;

use super::budget::{js_trim, js_trim_end, js_trim_start, JS_SPACE_CLASS};
use super::tool_input::{extract_json_string, JS_DOT_CLASS};

/// 探索类工具名（components/Chat/constants.ts `EXPLORATION_TOOL_NAMES`；TS 对照测试比对）。
pub const EXPLORATION_TOOL_NAMES: &[&str] = &[
    "read",
    "grep",
    "office_read",
    "memory_read",
    "fetch_page",
    "web_search",
    "browser_open",
    "browser_navigate",
    "browser_click",
    "browser_type",
    "browser_screenshot",
    "browser_get_text",
    "browser_execute_js",
    "browser_close",
    "browser",
    "conversation",
    "tool_search",
];
/// gate 拒绝码（tool-output/constants.ts `GATE_DENIED_CODES`；TS 对照测试比对）。
pub const GATE_DENIED_CODES: &[&str] = &[
    "ISSUE_EXEC_CAP_DENIED",
    "ISSUE_INDIRECT_EXEC_DENIED",
    "ISSUE_GATE_THREAD_UNKNOWN",
    "ISSUE_GATE_PARENT_MISSING",
    "ISSUE_GATE_CHAIN_INVALID",
    "ISSUE_GATE_LOOKUP_FAILED",
    "ISSUE_GATE_STORE_UNREADABLE",
    "ISSUE_GATE_STORE_BUSY",
    "ISSUE_TERMINAL_DENIED",
    "ISSUE_BROWSER_WRITE_DENIED",
    "ISSUE_SECRET_ENV_DENIED",
    "ISSUE_MANDATE_DENIED",
];
/// 拒绝码与说明之间的分隔符（`GATE_DENIED_CODE_SEPARATOR`）。
const GATE_DENIED_CODE_SEPARATOR: &str = ":";
/// 失败回执前缀（`TOOL_ERROR_PREFIX` / `TOOL_GATEWAY_ERROR_PREFIX` / `WEB_RESEARCH_ERROR_PREFIXES`）。
const FAILURE_PREFIXES: &[&str] = &["Error", "[error]", "fetch_page 失败", "web_search 失败"];
/// memory 工具查无此条的固定回执（`MEMORY_NOT_FOUND`）。
const MEMORY_NOT_FOUND: &str = "Memory entry not found.";
/// 结构化结果的字段与开头（toolOutputJson.ts `JSON_OPENERS`、`RESULT_FIELD_*`）。
const JSON_OPENERS: &[&str] = &["{", "["];
const RESULT_FIELD_ERROR: &str = "error";
const RESULT_FIELD_OK: &str = "ok";

const ACTION_KEY: &str = "action";
const TOOL_TEXT_FILE: &str = "text_file";
const TOOL_MEMORY: &str = "memory";
const TOOL_OFFICE: &str = "office";
const TEXT_FILE_EXPLORE_ACTIONS: &[&str] = &["read", "search"];
const MEMORY_EXPLORE_ACTIONS: &[&str] = &["read", "search", "get"];
const OFFICE_EXPLORE_ACTIONS: &[&str] = &["read_content", "inspect_layout", "list_versions"];
/// 截图工具（toolImages.ts `TOOL_NAME_TAKE_SCREENSHOT` / `TOOL_NAME_BROWSER_SCREENSHOT_LEGACY`）。
const SCREENSHOT_TOOLS: &[&str] = &["take_screenshot", "browser_screenshot"];
const TOOL_BROWSER: &str = "browser";
const BROWSER_ACTION_SCREENSHOT: &str = "screenshot";
/// 生图工具（`TOOL_NAME_CREATIVE_IMAGE`）。
const TOOL_CREATIVE_IMAGE: &str = "creative_image";
/// fileTypes.ts 里带 `modelViewable` 的扩展名。
const MODEL_VIEWABLE_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "bmp"];
const EXTENSION_SEPARATOR: char = '.';
const LINE_FEED: char = '\n';
const CARRIAGE_RETURN: char = '\r';

/// toolImages.ts `isScreenshotToolCall`。
pub fn is_screenshot(name: &str, input: &str) -> bool {
    SCREENSHOT_TOOLS.contains(&name)
        || (name == TOOL_BROWSER
            && extract_json_string(input, ACTION_KEY) == BROWSER_ACTION_SCREENSHOT)
}

/// processItems.ts `toolItem` 的 `deliverable`：生图或截图。
pub fn is_deliverable(name: &str, input: &str) -> bool {
    name == TOOL_CREATIVE_IMAGE || is_screenshot(name, input)
}

/// explorationToolPart.ts `isExplorationToolPart` 里的 `isExplorationCall`。入参不是合法 JSON 为否；
/// JSON 是 `null` 时 TS 读 `.action` 会抛错，这里按否。
pub fn is_exploration_call(name: &str, input: &str) -> bool {
    if is_screenshot(name, input) {
        return false;
    }
    if EXPLORATION_TOOL_NAMES.contains(&name) {
        return true;
    }
    let Ok(parsed) = serde_json::from_str::<Value>(input) else {
        return false;
    };
    let action = parsed.get(ACTION_KEY).and_then(Value::as_str).unwrap_or("");
    let actions = match name {
        TOOL_TEXT_FILE => TEXT_FILE_EXPLORE_ACTIONS,
        TOOL_MEMORY => MEMORY_EXPLORE_ACTIONS,
        TOOL_OFFICE => OFFICE_EXPLORE_ACTIONS,
        _ => return false,
    };
    actions.contains(&action)
}

/// toolOutputDisplay.ts `structuredErrorMessage(...) !== null`：整段是 JSON 对象，且 `error` 是非空串 /
/// 对象，或 `ok === false`。
fn is_structured_error(text: &str) -> bool {
    let text = js_trim(text);
    if !JSON_OPENERS.iter().any(|opener| text.starts_with(opener)) {
        return false;
    }
    let Ok(Value::Object(parsed)) = serde_json::from_str::<Value>(text) else {
        return false;
    };
    match parsed.get(RESULT_FIELD_ERROR) {
        Some(Value::String(message)) if !js_trim(message).is_empty() => true,
        Some(Value::Object(_)) => true,
        _ => parsed.get(RESULT_FIELD_OK) == Some(&Value::Bool(false)),
    }
}

/// toolOutputDisplay.ts `isFailedToolOutput`：失败前缀、gate 拒绝码、memory 查无此条、结构化错误。
pub fn is_failed_tool_output(output: &str) -> bool {
    if output.is_empty() {
        return false;
    }
    let text = js_trim_start(output);
    let prefixed = FAILURE_PREFIXES
        .iter()
        .any(|prefix| text.starts_with(prefix))
        || GATE_DENIED_CODES.iter().any(|code| {
            text.strip_prefix(code)
                .is_some_and(|rest| rest.starts_with(GATE_DENIED_CODE_SEPARATOR))
        });
    prefixed || js_trim_end(text) == MEMORY_NOT_FOUND || is_structured_error(text)
}

/// outputImagePaths.ts `OUTPUT_PATH_LINE`：`^\s*路径\s*[:：]\s*(.+?)\s*$`。
fn output_path_line_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        let pattern = format!(
            "^{s}*路径{s}*[:：]{s}*({dot}+?){s}*$",
            s = JS_SPACE_CLASS,
            dot = JS_DOT_CLASS
        );
        Regex::new(&pattern).expect("output path line pattern is valid")
    })
}

/// outputImagePaths.ts `PATH_QUERY_SUFFIX`：`[?#].*$`。
fn path_query_suffix_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        let pattern = format!("[?#]{dot}*$", dot = JS_DOT_CLASS);
        Regex::new(&pattern).expect("path query suffix pattern is valid")
    })
}

/// outputImagePaths.ts `isImageFilePath`：去掉查询串 / 锚点后按最后一个 `.` 之后的扩展名（不分大小写）。
fn is_image_file_path(path: &str) -> bool {
    let cleaned = path_query_suffix_re().replace(js_trim(path), "");
    cleaned
        .rfind(EXTENSION_SEPARATOR)
        .map(|dot| cleaned[dot + EXTENSION_SEPARATOR.len_utf8()..].to_lowercase())
        .is_some_and(|ext| MODEL_VIEWABLE_EXTENSIONS.contains(&ext.as_str()))
}

/// outputImagePaths.ts `extractOutputImagePaths`：`路径:` 行里的图片路径，去首尾空白、按原样去重。
/// 行按 `\r?\n` 切。
pub fn output_image_paths(output: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for line in output.split(LINE_FEED) {
        let line = line.strip_suffix(CARRIAGE_RETURN).unwrap_or(line);
        let Some(found) = output_path_line_re().captures(line).and_then(|c| c.get(1)) else {
            continue;
        };
        let path = js_trim(found.as_str());
        if path.is_empty() || !is_image_file_path(path) || out.iter().any(|seen| seen == path) {
            continue;
        }
        out.push(path.to_owned());
    }
    out
}
