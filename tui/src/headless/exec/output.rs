//! `stabledge exec` 的三种输出（对齐稿 v1.1 §4.3）。
//!
//! - `text`：回答正文写 stdout（stdout 是终端时边到边写，否则结束时一次写完，撤回过的不会混进去）；
//!   `-v` 时思考、工具进度、待办写 stderr；被拒的工具调用和失败原因不论 `-v` 都在结尾写 stderr。
//! - `json`：结束时一个对象。
//! - `jsonl`：每行一个本稿定义的稳定事件，不直接吐桥帧；新增字段只加不改，`v` 变了才有破坏性变化。
//!   正文以 `end.text` 为准；撤回时多一行 `{"type":"retract"}`（拼 `text` 增量的调用方据此清掉本次迭代）。

use std::io::Write;

use serde_json::{json, Map, Value};

use super::args::Format;
use crate::headless::turn::{output_text, Denied, Outcome, Todo, ToolCall, TurnResult, Update};
use crate::i18n::t;

/// 输出格式版本。
const FORMAT_VERSION: u32 = 1;
/// jsonl `tool_end.output` 最多多少字节（按字符边界截）。
const TOOL_OUTPUT_LIMIT: usize = 4 * 1024;

/// 这一轮的开头信息（`turn.send` 的应答）。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Start {
    pub thread_id: String,
    pub stream_id: String,
    pub mode: String,
    pub model: String,
    /// 实际按哪一档无人值守跑（宿主回了才有）。
    pub profile: Option<String>,
}

impl Start {
    fn fields(&self) -> Map<String, Value> {
        let mut map = Map::new();
        map.insert("v".into(), json!(FORMAT_VERSION));
        map.insert("thread_id".into(), json!(self.thread_id));
        map.insert("stream_id".into(), json!(self.stream_id));
        map.insert("mode".into(), json!(self.mode));
        map.insert("model".into(), json!(self.model));
        if let Some(profile) = &self.profile {
            map.insert("profile".into(), json!(profile));
        }
        map
    }
}

/// 一轮的结尾（`end` 事件、json 对象的后半）。
#[derive(Clone, Debug, PartialEq)]
pub struct End<'a> {
    pub outcome: Outcome,
    pub code: Option<&'a str>,
    pub message: Option<&'a str>,
    pub text: String,
    pub changed: bool,
    pub denied: &'a [Denied],
    pub duration_ms: u64,
}

impl<'a> End<'a> {
    pub fn of(result: &'a TurnResult, outcome: Outcome, duration_ms: u64) -> Self {
        Self {
            outcome,
            code: result.code.as_deref(),
            message: result.message.as_deref(),
            text: result.text(),
            changed: result.changed,
            denied: &result.denied,
            duration_ms,
        }
    }

    /// 没起成一轮（连不上、没登录、参数被宿主拒……）。
    pub fn failed(code: &'a str, message: &'a str, duration_ms: u64) -> Self {
        Self {
            outcome: Outcome::Failed,
            code: Some(code),
            message: Some(message),
            text: String::new(),
            changed: false,
            denied: &[],
            duration_ms,
        }
    }

    fn fields(&self, map: &mut Map<String, Value>) {
        map.insert("outcome".into(), json!(self.outcome.as_str()));
        map.insert("code".into(), json!(self.code));
        map.insert("message".into(), json!(self.message));
        map.insert("text".into(), json!(self.text));
        map.insert("changed".into(), json!(self.changed));
        map.insert("duration_ms".into(), json!(self.duration_ms));
    }
}

fn denied_json(denied: &Denied) -> Value {
    json!({"tool": denied.tool, "reason_code": denied.reason_code, "message": denied.message})
}

fn todos_json(todos: &[Todo]) -> Value {
    Value::Array(
        todos
            .iter()
            .map(|todo| json!({"content": todo.content, "status": todo.status}))
            .collect(),
    )
}

/// 按字节上限截到字符边界。
pub fn truncate(text: &str, limit: usize) -> &str {
    if text.len() <= limit {
        return text;
    }
    let mut end = limit;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

pub struct Output<O: Write, E: Write> {
    format: Format,
    verbose: bool,
    /// text 模式下 stdout 是终端：正文边到边写。
    live: bool,
    out: O,
    err: E,
    start: Start,
    /// live 时已经往 stdout 写过正文、最后一个字符不是换行。
    open_line: bool,
}

impl<O: Write, E: Write> Output<O, E> {
    pub fn new(format: Format, verbose: bool, live: bool, out: O, err: E) -> Self {
        Self {
            format,
            verbose,
            live,
            out,
            err,
            start: Start::default(),
            open_line: false,
        }
    }

    /// 给人看的一行说明（降档、`--cwd` 被忽略、连接进展……）：一律 stderr。
    pub fn note(&mut self, text: &str) {
        let _ = writeln!(self.err, "{text}");
    }

    fn line(&mut self, value: &Value) {
        let _ = writeln!(self.out, "{value}");
        let _ = self.out.flush();
    }

    pub fn start(&mut self, start: Start) {
        self.start = start;
        if self.format == Format::Jsonl {
            let mut map = self.start.fields();
            map.insert("type".into(), json!("start"));
            self.line(&Value::Object(map));
        }
    }

    pub fn update(&mut self, update: &Update) {
        match self.format {
            Format::Jsonl => self.jsonl(update),
            Format::Text => self.text(update),
            Format::Json => {}
        }
    }

    fn jsonl(&mut self, update: &Update) {
        let value = match update {
            Update::Text(delta) => json!({"type": "text", "delta": delta}),
            Update::Thinking(delta) => json!({"type": "thinking", "delta": delta}),
            Update::Retract => json!({"type": "retract"}),
            Update::ToolStart(call) => json!({
                "type": "tool_start", "call_id": call.call_id, "name": call.name, "input": call.input,
            }),
            Update::ToolEnd(call) => {
                let output = call.output.as_ref().map(output_text).unwrap_or_default();
                json!({
                    "type": "tool_end", "call_id": call.call_id, "ok": call.ok,
                    "output": truncate(&output, TOOL_OUTPUT_LIMIT),
                })
            }
            Update::Denied(denied) => {
                let mut value = denied_json(denied);
                value["type"] = json!("denied");
                value
            }
            Update::Todos(todos) => json!({"type": "todo", "items": todos_json(todos)}),
            Update::Permission(_) | Update::Question(_) => return,
        };
        self.line(&value);
    }

    fn text(&mut self, update: &Update) {
        match update {
            Update::Text(delta) if self.live => {
                let _ = write!(self.out, "{delta}");
                let _ = self.out.flush();
                if !delta.is_empty() {
                    self.open_line = !delta.ends_with('\n');
                }
            }
            Update::Retract if self.live => {
                self.close_line();
                self.note(&t("tui:exec.retracted"));
            }
            Update::Thinking(delta) if self.verbose => {
                let _ = write!(self.err, "{delta}");
            }
            Update::ToolStart(call) if self.verbose => {
                self.tool_line("tui:exec.verbose.toolStart", call)
            }
            Update::ToolEnd(call) if self.verbose => {
                let key = if call.ok {
                    "tui:exec.verbose.toolDone"
                } else {
                    "tui:exec.verbose.toolFailed"
                };
                self.tool_line(key, call);
            }
            Update::Todos(todos) if self.verbose => {
                for todo in todos {
                    let _ = writeln!(self.err, "  [{}] {}", todo.status, todo.content);
                }
            }
            _ => {}
        }
    }

    fn tool_line(&mut self, key: &str, call: &ToolCall) {
        let _ = writeln!(self.err, "{}", t!(key, name = call.name.as_str()));
    }

    fn close_line(&mut self) {
        if self.open_line {
            let _ = writeln!(self.out);
            let _ = self.out.flush();
            self.open_line = false;
        }
    }

    pub fn end(&mut self, end: &End<'_>) {
        match self.format {
            Format::Jsonl => {
                let mut map = Map::new();
                map.insert("type".into(), json!("end"));
                end.fields(&mut map);
                self.line(&Value::Object(map));
            }
            Format::Json => {
                let mut map = self.start.fields();
                end.fields(&mut map);
                let denied = end.denied.iter().map(denied_json).collect();
                map.insert("denied".into(), Value::Array(denied));
                self.line(&Value::Object(map));
            }
            Format::Text => self.text_end(end),
        }
    }

    fn text_end(&mut self, end: &End<'_>) {
        if self.live {
            self.close_line();
        } else if !end.text.is_empty() {
            let _ = writeln!(self.out, "{}", end.text.trim_end_matches('\n'));
            let _ = self.out.flush();
        }
        if !end.denied.is_empty() {
            let tools: Vec<&str> = end.denied.iter().map(|item| item.tool.as_str()).collect();
            let count = end.denied.len().to_string();
            let summary = t!(
                "tui:exec.deniedSummary",
                count = count.as_str(),
                tools = tools.join(", ").as_str()
            );
            self.note(&summary);
        }
        if end.outcome != Outcome::Completed {
            let reason = end.message.or(end.code).unwrap_or_default().to_owned();
            if !reason.is_empty() {
                self.note(&reason);
            }
        }
    }
}

#[cfg(test)]
#[path = "output_tests.rs"]
mod tests;
