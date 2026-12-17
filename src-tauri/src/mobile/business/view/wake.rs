//! 后台任务唤醒轮正文的解析（src/features/background-subagents/subagentWakeText.ts）：首行是送达标记，
//! 每个任务一段 `### 名称「标题」· 状态 · 用时 …`（英文定稿 `### name "title" · status · took …`），
//! 子代理提问一段 `### 名称「标题」提问`（`### name "title" asks`）。中文旧格式与英文定稿都认。

use std::sync::OnceLock;

use regex::{Captures, Regex};

use super::budget::{collapse_space, js_trim};

/// subagentWakeText.ts L13-30 `WAKE_MARKERS`。
const WAKE_MARKERS: &[&str] = &[
    "【后台子代理结论送达】",
    "【后台任务结果送达】",
    "【子代理提问】",
    "[Background subagent results]",
    "[Background task results]",
    "[Subagent question]",
];
/// subagentWakeText.ts L47-56 `STATUS_BY_LABEL`（sidecar `_STATUS_LABELS`）。
const STATUS_BY_LABEL: &[(&str, &str)] = &[
    ("完成", "done"),
    ("失败", "error"),
    ("已被用户中止", "cancelled"),
    ("超时", "timeout"),
    ("done", "done"),
    ("failed", "error"),
    ("stopped by the user", "cancelled"),
    ("timed out", "timeout"),
];
const STATUS_DONE: &str = "done";
const STATUS_QUESTION: &str = "question";
/// 终端后台任务的名称（`name === "terminal"`）。
const TERMINAL_NAME: &str = "terminal";
/// subagentWakeText.ts L77 `ENTRY_SPLIT = /\n\n(?=### )/`：在 `\n\n` 处切开，`### ` 留给下一段。
const ENTRY_SEPARATOR: &str = "\n\n";
const ENTRY_SPLIT_AT: &str = "\n\n### ";
/// subagentWakeText.ts L79-86 `TRAILERS`。
const TRAILERS: &[&str] = &[
    "\n\n请结合这些结论继续",
    "\n\n【子代理提问】",
    "\n\n回答后继续你手上的事",
    "\n\nContinue with these conclusions",
    "\n\n[Subagent question]",
    "\n\nAfter answering, continue your own work",
];
/// subagentWakeText.ts L62-66 `HEADING` / `HEADING_EN` / `QUESTION_HEADING` / `QUESTION_HEADING_EN`。
const HEADING: &str = r"^### ([^\n「]+?)「([\s\S]*?)」· ([^\n]+?) · 用时 ([^\n]+)(?:\n|$)";
const HEADING_EN: &str = r#"^### ([^\n"]+?) "([\s\S]*?)" · ([^\n]+?) · took ([^\n]+)(?:\n|$)"#;
const QUESTION_HEADING: &str = r"^### ([^\n「]+?)「([\s\S]*?)」提问(?:\n|$)";
const QUESTION_HEADING_EN: &str = r#"^### ([^\n"]+?) "([\s\S]*?)" asks(?:\n|$)"#;
/// subagentWakeText.ts L75 `WORKER_ID_LINE = /^worker_id: .*$/m`：JS 多行模式的行首认 `\n` `\r`
/// U+2028 U+2029 之后，`.` 不跨这四个字符；行首的换行符留在第 1 组里原样放回。
const WORKER_ID_LINE: &str = r"(^|[\n\r\x{2028}\x{2029}])worker_id: [^\n\r\x{2028}\x{2029}]*";
const KEEP_LINE_START: &str = "${1}";

/// subagentWakeText.ts L37 `WakeEntry`。
#[derive(Debug, Clone, PartialEq)]
pub struct WakeEntry {
    pub name: String,
    pub title: String,
    pub status: &'static str,
    pub elapsed: String,
    pub body: String,
    pub terminal: bool,
}

fn cached(cell: &'static OnceLock<Regex>, pattern: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(pattern).expect("wake heading pattern is valid"))
}

fn finished_headings() -> [&'static Regex; 2] {
    static ZH: OnceLock<Regex> = OnceLock::new();
    static EN: OnceLock<Regex> = OnceLock::new();
    [cached(&ZH, HEADING), cached(&EN, HEADING_EN)]
}

fn question_headings() -> [&'static Regex; 2] {
    static ZH: OnceLock<Regex> = OnceLock::new();
    static EN: OnceLock<Regex> = OnceLock::new();
    [
        cached(&ZH, QUESTION_HEADING),
        cached(&EN, QUESTION_HEADING_EN),
    ]
}

/// subagentWakeText.ts L88 `isSubagentWakeText`。
pub fn is_subagent_wake_text(text: &str) -> bool {
    WAKE_MARKERS.iter().any(|marker| text.starts_with(marker))
}

/// `text.split(ENTRY_SPLIT)`。
fn entry_blocks(text: &str) -> Vec<&str> {
    let mut blocks = Vec::new();
    let mut start = 0;
    while let Some(found) = text[start..].find(ENTRY_SPLIT_AT) {
        let at = start + found;
        blocks.push(&text[start..at]);
        start = at + ENTRY_SEPARATOR.len();
    }
    blocks.push(&text[start..]);
    blocks
}

/// subagentWakeText.ts L102 `stripTrailers`。
fn strip_trailers(block: &str) -> &str {
    let cut = TRAILERS
        .iter()
        .filter_map(|trailer| block.find(trailer))
        .min();
    cut.map_or(block, |index| &block[..index])
}

/// subagentWakeText.ts L93 `shortestMatch`：块首匹配上的最短一个，等长取先列出的。
fn shortest_match<'t>(patterns: [&'static Regex; 2], block: &'t str) -> Option<Captures<'t>> {
    patterns
        .iter()
        .filter_map(|pattern| pattern.captures(block))
        .fold(None, |best: Option<Captures<'t>>, found| match best {
            Some(best) if best[0].len() <= found[0].len() => Some(best),
            _ => Some(found),
        })
}

/// subagentWakeText.ts L107 `bodyAfter`：去掉标题行与第一处 `worker_id:` 行的内容。
fn body_after(block: &str, heading: &str) -> String {
    static WORKER_ID: OnceLock<Regex> = OnceLock::new();
    let rest = &block[heading.len()..];
    let body = cached(&WORKER_ID, WORKER_ID_LINE).replacen(rest, 1, KEEP_LINE_START);
    js_trim(&body).to_owned()
}

/// subagentWakeText.ts L109 `oneLine`。
fn one_line(title: &str) -> String {
    js_trim(&collapse_space(title)).to_owned()
}

/// subagentWakeText.ts L111 `parseBlock`：两种标题都匹配上时取先结束的那个。
fn parse_block(block: &str) -> Option<WakeEntry> {
    let finished = shortest_match(finished_headings(), block);
    let question = shortest_match(question_headings(), block);
    let finished = finished.filter(|found| {
        question
            .as_ref()
            .is_none_or(|asked| found[0].len() <= asked[0].len())
    });
    if let Some(found) = finished {
        let label = &found[3];
        let status = STATUS_BY_LABEL.iter().find(|(text, _)| *text == label);
        return Some(WakeEntry {
            name: found[1].to_owned(),
            title: one_line(&found[2]),
            status: status.map_or(STATUS_DONE, |(_, status)| *status),
            elapsed: found[4].to_owned(),
            body: body_after(block, &found[0]),
            terminal: &found[1] == TERMINAL_NAME,
        });
    }
    let asked = question?;
    Some(WakeEntry {
        name: asked[1].to_owned(),
        title: one_line(&asked[2]),
        status: STATUS_QUESTION,
        elapsed: String::new(),
        body: body_after(block, &asked[0]),
        terminal: false,
    })
}

/// subagentWakeText.ts L144 `parseSubagentWake`：首段是标记行，从第二段起每段一个条目。
pub fn parse_subagent_wake(text: &str) -> Vec<WakeEntry> {
    entry_blocks(text)
        .into_iter()
        .skip(1)
        .filter_map(|block| parse_block(strip_trailers(block)))
        .collect()
}
