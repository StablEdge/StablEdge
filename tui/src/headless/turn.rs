//! 单轮归约器：一轮的 `stream` 帧序列加最后的 `turn_end` → [`TurnResult`]。ACP 的 stopReason 和 exec
//! 的退出码都只从这里算；边归约边吐 [`Update`]（ACP 的 session/update、exec 的 jsonl 都由它翻）。
//!
//! 结局（[`Outcome`]）优先取 `turn_end` 的 `outcome` / `code`（宿主补丁 G1）；老宿主没有时按
//! 见过中止 > `error` 非空 > 完成推断，码取最后一条 `error` 帧的 `code`。
//! 按 `stream_id` 分轮、先到先存见 [`super::stream`]。

use serde_json::Value;

use crate::protocol::frames;

/// 帧和 `turn_end` 里用到的字段。
mod fields {
    pub const TYPE: &str = "type";
    pub const CONTENT: &str = "content";
    pub const ITERATION: &str = "model_iteration_id";
    pub const TOOL: &str = "tool";
    pub const CALL_ID: &str = "call_id";
    pub const INPUT: &str = "input";
    pub const OUTPUT: &str = "output";
    pub const EXECUTED: &str = "executed";
    pub const REASON_CODE: &str = "reason_code";
    pub const CODE: &str = "code";
    pub const MESSAGE: &str = "message";
    pub const REASON: &str = "reason";
    pub const TODOS: &str = "todos";
    pub const TODO: &str = "todo";
    pub const TODO_ID: &str = "todo_id";
    pub const INDEX: &str = "index";
    pub const ID: &str = "id";
    pub const STATUS: &str = "status";
    pub const PLAN: &str = "plan";
    pub const OUTCOME: &str = "outcome";
    pub const ERROR: &str = "error";
    pub const CHANGED: &str = "changed";
}

/// `done.reason` 里表示被中止的值。
const REASON_ABORTED: &str = "aborted";

/// 一轮怎么结束的（同 G1 的 `turn_end.outcome`）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    Completed,
    Failed,
    Aborted,
}

impl Outcome {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Completed => "completed",
            Self::Failed => "failed",
            Self::Aborted => "aborted",
        }
    }

    fn parse(text: &str) -> Option<Self> {
        [Self::Completed, Self::Failed, Self::Aborted]
            .into_iter()
            .find(|outcome| outcome.as_str() == text)
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct ToolCall {
    pub call_id: String,
    pub name: String,
    pub input: Value,
    /// 还没有结果时 `None`。
    pub output: Option<Value>,
    /// 执行了且没被拦下（`executed` 不是 `false`）。
    pub ok: bool,
}

/// 被拦下的工具调用（无人值守越权、审批被拒）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Denied {
    pub tool: String,
    pub reason_code: String,
    pub message: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Todo {
    pub id: Option<String>,
    pub content: String,
    pub status: String,
}

/// 归约时吐出的一步（只列前端要翻的）。
#[derive(Clone, Debug, PartialEq)]
pub enum Update {
    Text(String),
    Thinking(String),
    /// 撤回这次迭代已发的正文；前端要整段重发时用 [`TurnResult::text`]。
    Retract,
    ToolStart(ToolCall),
    ToolEnd(ToolCall),
    Denied(Denied),
    Todos(Vec<Todo>),
    /// 审批卡、提问卡：原帧交给前端。
    Permission(Value),
    Question(Value),
}

/// 一轮的结果。
#[derive(Clone, Debug, Default, PartialEq)]
pub struct TurnResult {
    /// 按迭代分段的正文，撤回时整段去掉。
    segments: Vec<(Option<String>, String)>,
    pub tools: Vec<ToolCall>,
    pub todos: Vec<Todo>,
    pub denied: Vec<Denied>,
    pub changed: bool,
    /// `turn_end` 到了才有。
    pub outcome: Option<Outcome>,
    pub code: Option<String>,
    pub message: Option<String>,
    aborted: bool,
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn optional(value: &Value, key: &str) -> Option<String> {
    Some(text(value, key).trim())
        .filter(|item| !item.is_empty())
        .map(str::to_owned)
}

/// 工具输出可能是串也可能是对象：串原样，其余按 JSON 写成一行。
pub fn output_text(output: &Value) -> String {
    match output {
        Value::String(text) => text.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

fn parse_todo(item: &Value) -> Todo {
    Todo {
        id: optional(item, fields::ID),
        content: text(item, fields::CONTENT).to_owned(),
        status: text(item, fields::STATUS).to_owned(),
    }
}

fn parse_todos(list: &Value) -> Vec<Todo> {
    list.as_array()
        .map(|items| items.iter().map(parse_todo).collect())
        .unwrap_or_default()
}

impl TurnResult {
    /// 现在的正文（撤回过的不算）。
    pub fn text(&self) -> String {
        self.segments
            .iter()
            .map(|(_, part)| part.as_str())
            .collect()
    }

    /// 一帧 `stream` 的 `data`。
    pub fn apply(&mut self, frame: &Value) -> Vec<Update> {
        let content = || text(frame, fields::CONTENT).to_owned();
        match text(frame, fields::TYPE) {
            frames::TOKEN => {
                let iteration = optional(frame, fields::ITERATION);
                let delta = content();
                match self.segments.last_mut() {
                    Some((last, part)) if *last == iteration => part.push_str(&delta),
                    _ => self.segments.push((iteration, delta.clone())),
                }
                vec![Update::Text(delta)]
            }
            frames::TOKEN_RETRACT => {
                // 不带迭代号时撤回最近那次迭代。
                let last = self.segments.last().map(|(id, _)| id.clone());
                let iteration = optional(frame, fields::ITERATION).map(Some).or(last);
                let before = self.segments.len();
                if let Some(iteration) = iteration {
                    self.segments.retain(|(id, _)| *id != iteration);
                }
                if self.segments.len() == before {
                    return Vec::new();
                }
                vec![Update::Retract]
            }
            frames::THINKING => {
                vec![Update::Thinking(content())]
            }
            frames::TOOL_START => {
                let call = ToolCall {
                    call_id: text(frame, fields::CALL_ID).to_owned(),
                    name: text(frame, fields::TOOL).to_owned(),
                    input: frame.get(fields::INPUT).cloned().unwrap_or(Value::Null),
                    output: None,
                    ok: true,
                };
                self.tools.push(call.clone());
                vec![Update::ToolStart(call)]
            }
            frames::TOOL_RESULT => self.tool_result(frame),
            frames::TODO_UPDATE => self.set_todos(parse_todos(&frame[fields::TODOS])),
            frames::PLAN_DONE => self.set_todos(parse_todos(&frame[fields::PLAN][fields::TODOS])),
            frames::TODO_DELTA => self.todo_delta(&frame[fields::TODO]),
            frames::TODO_STATUS => self.todo_status(frame),
            frames::PERMISSION => vec![Update::Permission(frame.clone())],
            frames::QUESTION => vec![Update::Question(frame.clone())],
            frames::ERROR => {
                self.code = optional(frame, fields::CODE).or(self.code.take());
                self.message = optional(frame, fields::MESSAGE).or(self.message.take());
                Vec::new()
            }
            frames::DONE => {
                self.aborted |= text(frame, fields::REASON) == REASON_ABORTED;
                Vec::new()
            }
            _ => Vec::new(),
        }
    }

    fn tool_result(&mut self, frame: &Value) -> Vec<Update> {
        let call_id = text(frame, fields::CALL_ID);
        let ok = frame.get(fields::EXECUTED).and_then(Value::as_bool) != Some(false);
        let output = frame.get(fields::OUTPUT).cloned().unwrap_or(Value::Null);
        let index = match self.tools.iter().position(|call| call.call_id == call_id) {
            Some(index) => index,
            // 被拦下的调用可能只有结果、没有开始。
            None => {
                self.tools.push(ToolCall {
                    call_id: call_id.to_owned(),
                    name: text(frame, fields::TOOL).to_owned(),
                    input: Value::Null,
                    output: None,
                    ok,
                });
                self.tools.len() - 1
            }
        };
        let call = &mut self.tools[index];
        call.output = Some(output.clone());
        call.ok = ok;
        let mut out = vec![Update::ToolEnd(call.clone())];
        if !ok {
            let denied = Denied {
                tool: call.name.clone(),
                reason_code: optional(frame, fields::REASON_CODE)
                    .or_else(|| optional(frame, fields::CODE))
                    .unwrap_or_default(),
                message: output_text(&output),
            };
            self.denied.push(denied.clone());
            out.push(Update::Denied(denied));
        }
        out
    }

    fn set_todos(&mut self, todos: Vec<Todo>) -> Vec<Update> {
        self.todos = todos;
        vec![Update::Todos(self.todos.clone())]
    }

    /// 按 `id` 合并一条；没有这条就追加。
    fn todo_delta(&mut self, todo: &Value) -> Vec<Update> {
        if !todo.is_object() {
            return Vec::new();
        }
        let todo = parse_todo(todo);
        match self
            .todos
            .iter_mut()
            .find(|item| item.id.is_some() && item.id == todo.id)
        {
            Some(item) => *item = todo,
            None => self.todos.push(todo),
        }
        vec![Update::Todos(self.todos.clone())]
    }

    /// `todo_id` 或 `index` 换状态。
    fn todo_status(&mut self, frame: &Value) -> Vec<Update> {
        let status = text(frame, fields::STATUS).to_owned();
        let by_id = optional(frame, fields::TODO_ID);
        let index = match by_id {
            Some(id) => self
                .todos
                .iter()
                .position(|item| item.id.as_ref() == Some(&id)),
            None => frame[fields::INDEX]
                .as_u64()
                .and_then(|index| usize::try_from(index).ok())
                .filter(|index| *index < self.todos.len()),
        };
        let Some(index) = index else {
            return Vec::new();
        };
        self.todos[index].status = status;
        vec![Update::Todos(self.todos.clone())]
    }

    /// `turn_end` 的 `data`：定结局。
    pub fn finish(&mut self, end: &Value) {
        let changes = &end[fields::CHANGED];
        self.changed = changes.as_array().is_some_and(|list| !list.is_empty())
            || changes.as_bool() == Some(true);
        let error = optional(end, fields::ERROR);
        self.code = optional(end, fields::CODE).or(self.code.take());
        self.message = crate::turn_denial::image_hint(self.code.as_deref())
            .or_else(|| error.clone())
            .or(self.message.take());
        // 宿主给了就用（不认识的值按失败，同桥 1.9.0 §4.13）；老宿主没有这个字段才自己推。
        let given = text(end, fields::OUTCOME);
        let outcome = if !given.is_empty() {
            Outcome::parse(given).unwrap_or(Outcome::Failed)
        } else if self.aborted {
            Outcome::Aborted
        } else if error.is_some() || self.code.is_some() {
            Outcome::Failed
        } else {
            Outcome::Completed
        };
        self.outcome = Some(outcome);
    }
}

#[cfg(test)]
#[path = "turn_tests.rs"]
mod tests;
