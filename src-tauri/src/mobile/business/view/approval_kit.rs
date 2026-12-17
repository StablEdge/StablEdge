//! 手机审批卡详情的上限与拼装工具（src/features/mobile-companion/bridgeApprovalKit.ts）：
//! 字段裁剪（L119 `Card`）、紧凑 JSON（L108 `compactInput`、`JSON.stringify`）、文本差异（L159 `DiffBuilder`、L218 `fileDiff`、L239 `unifiedDiff`）。

use serde_json::{json, Map, Value};

use super::budget::{
    collapse_space, is_js_space, js_number_text, js_trim, utf16_len, utf16_prefix, ELLIPSIS,
};

/// bridgeApprovalKit.ts L63 `APPROVAL_LIMITS`（UTF-16 码元）。
pub const LIMIT_ACTION: usize = 60;
pub const LIMIT_TARGET: usize = 300;
pub const LIMIT_DETAIL: usize = 1500;
const LIMIT_DIFF_PREVIEW: usize = 1200;
pub const LIMIT_ITEMS: usize = 5;
pub const LIMIT_ITEM_NAME: usize = 60;
pub const LIMIT_ITEM_CMD: usize = 300;
pub const LIMIT_ITEM_ENV: usize = 8;
pub const LIMIT_ITEM_ENV_CHARS: usize = 40;
pub const LIMIT_RISK_CODES: usize = 8;
pub const LIMIT_RISK_CODE_CHARS: usize = 80;
pub const LIMIT_RISK_REASON: usize = 300;
pub const LIMIT_SUBAGENT: usize = 60;
pub const LIMIT_EXTERNAL_ISSUE: usize = 120;
/// bridgeApprovalKit.ts L80 `RISK_HIGH`。
pub const RISK_HIGH: &str = "high";
/// bridgeApprovalKit.ts L86 `APPROVAL_TEXT_KEY`（chat 文案键）。
pub const KEY_CROSS_PROJECT: &str = "permission.mobile.crossProject";
pub const KEY_GLOBAL: &str = "permission.conversationCreate.global";
pub const KEY_EXTERNAL_UNKNOWN: &str = "permission.mobile.externalSession";
pub const KEY_LOGIN_SHARING_ON: &str = "permission.mobile.loginSharingOn";
pub const KEY_LOGIN_SHARING_OFF: &str = "permission.mobile.loginSharingOff";
pub const KEY_FILE_COUNT: &str = "changes.files";
/// bridgeApprovalKit.ts L96 `HUNK_GAP`。
const HUNK_GAP: &str = "  ⋯";
pub const PREFIX_ADD: &str = "+ ";
pub const PREFIX_DEL: &str = "- ";
const PREFIX_KEEP: &str = "  ";
const ACTION_NAME: &str = "action_name";
/// `/[\s"']/`：要加引号的参数。
const QUOTE_CHARS: [char; 2] = ['"', '\''];
/// 数组下标形的键（`Object.keys` 排在最前、按数值升序）的上限 2^32 - 2。
const MAX_ARRAY_INDEX: u64 = 4_294_967_294;

/// 各类卡片自己算出的部分（bridgeApprovalKit.ts L47 `ApprovalPart`）；空串字段按缺省处理。
#[derive(Debug, Default)]
pub struct Part {
    pub kind: &'static str,
    pub title: String,
    pub target: String,
    pub detail: String,
    pub diff: Option<Value>,
    pub items: Option<Vec<Value>>,
    pub deny_only: bool,
    pub codes: Vec<String>,
    pub high: bool,
    pub reason: String,
    pub external: Option<String>,
    pub single_call: bool,
}

impl Part {
    pub fn new(kind: &'static str) -> Self {
        Self {
            kind,
            ..Self::default()
        }
    }
}

/// bridgeApprovalKit.ts L104 `strings`：数组里的字符串项。
pub fn strings(value: Option<&Value>) -> Vec<String> {
    let items = value.and_then(Value::as_array).into_iter().flatten();
    items.filter_map(Value::as_str).map(str::to_owned).collect()
}

/// bridgeApprovalKit.ts L108 `compactInput`：去掉已单独发送的 `action_name`。
pub fn compact_input(input: &Map<String, Value>) -> Value {
    let mut rest = input.clone();
    rest.shift_remove(ACTION_NAME);
    Value::Object(rest)
}

/// bridgeApprovalKit.ts L114 `quoteArg`。
pub fn quote_arg(arg: &str) -> String {
    let special = |c: char| is_js_space(c) || QUOTE_CHARS.contains(&c);
    if arg.is_empty() || arg.chars().any(special) {
        return js_string(arg);
    }
    arg.to_owned()
}

/// `JSON.stringify(text)`（serde_json 的转义与 JS 相同）。
pub fn js_string(text: &str) -> String {
    serde_json::to_string(text).unwrap_or_default()
}

fn array_index(key: &str) -> Option<u64> {
    let digits = !key.is_empty() && key.bytes().all(|b| b.is_ascii_digit());
    let canonical = digits && (key == "0" || !key.starts_with('0'));
    key.parse::<u64>()
        .ok()
        .filter(|index| canonical && *index <= MAX_ARRAY_INDEX)
}

/// `JSON.stringify(value)`：数字按 JS 写法（`1.0` → `1`），对象键按 `Object.keys` 的顺序（下标形的键升序在前，其余按插入顺序）。
pub fn js_stringify(value: &Value) -> String {
    match value {
        Value::Number(number) => js_number_text(number.as_f64().unwrap_or(f64::NAN)),
        Value::String(text) => js_string(text),
        Value::Array(items) => {
            let items: Vec<String> = items.iter().map(js_stringify).collect();
            format!("[{}]", items.join(","))
        }
        Value::Object(map) => {
            let mut indexed: Vec<(u64, &String)> = Vec::new();
            let mut named: Vec<&String> = Vec::new();
            for key in map.keys() {
                match array_index(key) {
                    Some(index) => indexed.push((index, key)),
                    None => named.push(key),
                }
            }
            indexed.sort_by_key(|(index, _)| *index);
            let keys = indexed.into_iter().map(|(_, key)| key).chain(named);
            let fields: Vec<String> = keys
                .map(|key| format!("{}:{}", js_string(key), js_stringify(&map[key])))
                .collect();
            format!("{{{}}}", fields.join(","))
        }
        _ => value.to_string(),
    }
}

/// bridgeApprovalKit.ts L119 `Card`：任一字段被裁就记下，最后给整卡标 `truncated`。
#[derive(Debug, Default)]
pub struct Card {
    pub truncated: bool,
}

impl Card {
    /// L123 `text`：保留换行，超长裁到 `limit`（含省略号）。
    pub fn text(&mut self, value: &str, limit: usize) -> String {
        let normalized = value.replace("\r\n", "\n");
        let trimmed = js_trim(&normalized);
        if utf16_len(trimmed) <= limit {
            return trimmed.to_owned();
        }
        self.truncated = true;
        let mut out = utf16_prefix(trimmed, limit.saturating_sub(1)).to_owned();
        out.push(ELLIPSIS);
        out
    }

    /// L131 `line`：空白折叠成一个空格。
    pub fn line(&mut self, value: &str, limit: usize) -> String {
        self.text(&collapse_space(value), limit)
    }

    /// L135 `list`。
    pub fn list<T: Clone>(&mut self, values: &[T], limit: usize) -> Vec<T> {
        self.truncated |= values.len() > limit;
        values.iter().take(limit).cloned().collect()
    }

    /// L140 `json`。
    pub fn json(&mut self, value: &Value) -> String {
        self.text(&js_stringify(value), LIMIT_DETAIL)
    }
}

/// bridgeApprovalKit.ts L151 `splitLines`。
pub fn split_lines(text: &str) -> Vec<String> {
    if text.is_empty() {
        return Vec::new();
    }
    let normalized = text.replace("\r\n", "\n");
    let body = normalized.strip_suffix('\n').unwrap_or(&normalized);
    body.split('\n').map(str::to_owned).collect()
}

/// bridgeApprovalKit.ts L159 `DiffBuilder`：增删行数按全文算，`build` 时裁到预览上限。
#[derive(Debug, Default)]
pub struct DiffBuilder {
    add: usize,
    del: usize,
    lines: Vec<String>,
    pub partial: bool,
}

impl DiffBuilder {
    pub fn push(&mut self, prefix: &str, text: &str) {
        for line in split_lines(text) {
            self.lines.push(format!("{prefix}{line}"));
            if prefix == PREFIX_ADD {
                self.add += 1;
            } else if prefix == PREFIX_DEL {
                self.del += 1;
            }
        }
    }

    pub fn gap(&mut self) {
        if !self.lines.is_empty() {
            self.lines.push(HUNK_GAP.to_owned());
        }
    }

    /// L180 `replace`：去掉首尾相同的行，剩下的旧行记删、新行记增。
    pub fn replace(&mut self, before: &str, after: &str) {
        let (old, new) = (split_lines(before), split_lines(after));
        let mut head = 0;
        while head < old.len() && head < new.len() && old[head] == new[head] {
            head += 1;
        }
        let mut tail = 0;
        while tail < old.len() - head
            && tail < new.len() - head
            && old[old.len() - 1 - tail] == new[new.len() - 1 - tail]
        {
            tail += 1;
        }
        self.push(PREFIX_DEL, &old[head..old.len() - tail].join("\n"));
        self.push(PREFIX_ADD, &new[head..new.len() - tail].join("\n"));
    }

    /// L199 `build`：`{add, del, preview, truncated?}`。
    pub fn build(&self, card: &mut Card) -> Option<Value> {
        if self.lines.is_empty() {
            return None;
        }
        let mut preview = String::new();
        let mut truncated = self.partial;
        for line in &self.lines {
            let next = if preview.is_empty() {
                line.clone()
            } else {
                format!("{preview}\n{line}")
            };
            if utf16_len(&next) > LIMIT_DIFF_PREVIEW {
                truncated = true;
                if preview.is_empty() {
                    preview = utf16_prefix(line, LIMIT_DIFF_PREVIEW - 1).to_owned();
                    preview.push(ELLIPSIS);
                }
                break;
            }
            preview = next;
        }
        let mut diff = json!({ "add": self.add, "del": self.del, "preview": preview });
        if truncated {
            card.truncated = true;
            diff["truncated"] = Value::Bool(true);
        }
        Some(diff)
    }
}

/// bridgeApprovalKit.ts L218 `fileDiff`：create 的 content、modify 的 old_text/new_text、delete_text、edits[]。
pub fn file_diff(input: &Map<String, Value>, card: &mut Card) -> Option<Value> {
    let mut diff = DiffBuilder::default();
    let empty = Map::new();
    let edits = input.get("edits").and_then(Value::as_array);
    if let Some(edits) = edits.filter(|edits| !edits.is_empty()) {
        for edit in edits {
            let record = edit.as_object().unwrap_or(&empty);
            diff.gap();
            match text(record, "delete_text") {
                Some(deleted) => diff.push(PREFIX_DEL, deleted),
                None => diff.replace(
                    text(record, "old_text").unwrap_or(""),
                    text(record, "new_text").unwrap_or(""),
                ),
            }
        }
    } else if let Some(deleted) = text(input, "delete_text") {
        diff.push(PREFIX_DEL, deleted);
    } else if text(input, "old_text").is_some() || text(input, "new_text").is_some() {
        let old = text(input, "old_text").unwrap_or("");
        diff.replace(old, text(input, "new_text").unwrap_or(""));
    } else if let Some(content) = text(input, "content") {
        diff.push(PREFIX_ADD, content);
    }
    diff.build(card)
}

/// 取一个字符串字段（闭包写法推不出返回值跟 `record` 同寿命，故用函数）。
fn text<'a>(record: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    record.get(key).and_then(Value::as_str)
}

/// bridgeApprovalKit.ts L239 `unifiedDiff`：跳过 `---` / `+++` 头，`@@` 行换成分隔行。
pub fn unified_diff(text: &str, card: &mut Card) -> Option<Value> {
    let mut diff = DiffBuilder::default();
    for line in split_lines(text) {
        if line.starts_with("--- ") || line.starts_with("+++ ") {
            continue;
        }
        if line.starts_with("@@") {
            diff.gap();
        } else if let Some(rest) = line.strip_prefix('+') {
            diff.push(PREFIX_ADD, rest);
        } else if let Some(rest) = line.strip_prefix('-') {
            diff.push(PREFIX_DEL, rest);
        } else if let Some(rest) = line.strip_prefix(' ') {
            diff.push(PREFIX_KEEP, rest);
        }
    }
    diff.build(card)
}
