//! 对话流的数据：一串块（设计稿 §2），以及把宿主推来的帧改进这串块。只改数据，不碰终端。

mod plan;
mod todo;
mod tools;

pub use todo::{count_label, dock_parts, expand_target, ExpandTarget, TodoItem, TodoState};

use std::time::Instant;

use ratatui::text::Line;
use serde_json::Value;

use crate::protocol::frames;
use crate::text::one_line;

/// 子代理任务显示多长。
const TASK_MAX: usize = 80;
/// 撤回整次调用的 scope（`docs/events.md` token_retract）。
const RETRACT_ATTEMPT: &str = "attempt";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ToolState {
    Running,
    Ok,
    Failed,
    Waiting,
}

#[derive(Clone, Debug)]
pub struct Tool {
    pub call_id: String,
    pub name: String,
    pub summary: String,
    pub state: ToolState,
    pub result: Option<String>,
    pub started: Instant,
    pub elapsed: Option<std::time::Duration>,
    pub iteration: String,
    /// 由审批帧先建出来的行：审批帧只带审批 id，真正的调用 id 等 `tool_start` 来了再认领。
    pub awaiting_start: bool,
}

#[derive(Clone, Debug)]
pub struct Change {
    pub kind: char,
    pub path: String,
    pub added: u64,
    pub removed: u64,
}

#[derive(Clone, Debug)]
pub enum Block {
    User(String),
    Assistant {
        text: String,
        iteration: String,
    },
    Thinking {
        text: String,
        iteration: String,
        started: Instant,
        secs: Option<u64>,
    },
    Tool(Tool),
    ToolGroup {
        tools: Vec<Tool>,
        expanded: bool,
    },
    Todo(Vec<TodoItem>),
    /// 计划模式的方案卡（`transcript::plan`）。
    Plan(Box<crate::plan::PlanCard>),
    Subagent {
        id: String,
        name: String,
        task: String,
        started: Instant,
        outcome: Option<(bool, u64)>,
    },
    File {
        name: String,
        path: String,
    },
    Changes {
        heading: String,
        items: Vec<Change>,
    },
    Divider(String),
    Notice(String),
    Warn(String),
    Error {
        title: String,
        message: String,
    },
    Retracted,
    /// 命令的输出（对话列表、帮助等），已经排好样式。
    Lines(Vec<Line<'static>>),
}

#[derive(Default)]
pub struct Transcript {
    pub blocks: Vec<Block>,
    /// 往上翻了多少行；0 = 贴底跟随。
    pub scroll: usize,
    /// 上一帧最多能往上翻多少行（渲染时回填；滚到这里就是到顶了，往前翻页用）。
    pub max_scroll: usize,
    /// 翻上去以后又来了新内容。
    pub unseen: bool,
    /// 这一轮从第几块开始。
    pub turn_start: usize,
    pub show_thinking: bool,
    /// 停靠的待办条展开成列表（Ctrl+O）；轮末收起。
    pub todo_expanded: bool,
    /// 工具组默认展不展开：宿主的「展开所有执行过程」偏好（`tools.rs` 的 `set_expand_default`）。
    pub expand_groups: bool,
}

fn field<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn call_id(frame: &Value) -> String {
    ["call_id", "tool_call_id", "id"]
        .iter()
        .find_map(|k| frame.get(*k).and_then(Value::as_str))
        .unwrap_or_default()
        .to_owned()
}

/// `turn_end.changed` / `changes.list` 的一项。
pub fn change_of(item: &Value) -> Change {
    let kind = match field(item, "kind") {
        "created" => '+',
        "deleted" => '-',
        _ => '~',
    };
    Change {
        kind,
        path: field(item, "path").to_owned(),
        added: item.get("added").and_then(Value::as_u64).unwrap_or(0),
        removed: item.get("removed").and_then(Value::as_u64).unwrap_or(0),
    }
}

impl Transcript {
    pub fn push(&mut self, block: Block) {
        self.blocks.push(block);
        if self.scroll > 0 {
            self.unseen = true;
        }
    }

    pub fn clear(&mut self) {
        self.blocks.clear();
        self.scroll = 0;
        self.unseen = false;
        self.turn_start = 0;
    }

    pub fn begin_turn(&mut self, text: &str) {
        self.scroll = 0;
        self.unseen = false;
        self.push(Block::User(text.to_owned()));
        self.turn_start = self.blocks.len();
    }

    /// 结束正在进行的思考：记下用了几秒。
    fn close_thinking(&mut self) {
        if let Some(Block::Thinking { started, secs, .. }) = self.blocks.last_mut() {
            if secs.is_none() {
                *secs = Some(started.elapsed().as_secs().max(1));
            }
        }
    }

    /// 一帧流式内容改进对话流；返回这一轮多了几次工具调用。
    pub fn apply(&mut self, frame: &Value) -> usize {
        let iteration = field(frame, "model_iteration_id").to_owned();
        match field(frame, "type") {
            frames::TOKEN => self.token(field(frame, "content"), iteration),
            frames::THINKING => match self.blocks.last_mut() {
                Some(Block::Thinking {
                    text,
                    iteration: it,
                    secs: None,
                    ..
                }) if *it == iteration => text.push_str(field(frame, "content")),
                _ => self.push(Block::Thinking {
                    text: field(frame, "content").to_owned(),
                    iteration,
                    started: Instant::now(),
                    secs: None,
                }),
            },
            frames::TOOL_START => return self.tool_start(frame, iteration),
            frames::TOOL_RESULT => return self.tool_result(frame),
            frames::PERMISSION => self.tool_waiting(frame),
            frames::FILE_OUTPUT => {
                let name = match field(frame, "file_name") {
                    "" => field(frame, "title"),
                    n => n,
                };
                self.close_thinking();
                self.push(Block::File {
                    name: name.to_owned(),
                    path: field(frame, "stored_path").to_owned(),
                });
            }
            frames::TODO_UPDATE => self.todos(frame),
            frames::PLAN_DONE => self.plan_done(frame),
            frames::PLAN_EXECUTE_STARTED => self.plan_execute_started(frame),
            frames::TODO_DELTA => self.plan_todo_delta(frame),
            frames::TOKEN_RETRACT => self.retract(&iteration, field(frame, "scope")),
            frames::WORKER_SPAWNED => self.push(Block::Subagent {
                id: field(frame, "worker_id").to_owned(),
                // sidecar 发 `agent_name`（办公室成员是角色名），老帧回落 `name`。
                name: crate::workers::worker_name(frame),
                task: one_line(field(frame, "task"), TASK_MAX),
                started: Instant::now(),
                outcome: None,
            }),
            frames::WORKER_DONE => self.worker_done(frame),
            frames::ERROR => self.push(Block::Error {
                title: t!("tui:chat.turnError"),
                message: crate::turn_denial::message(frame),
            }),
            _ => {}
        }
        0
    }

    fn token(&mut self, content: &str, iteration: String) {
        self.close_thinking();
        match self.blocks.last_mut() {
            Some(Block::Assistant {
                text,
                iteration: it,
            }) if *it == iteration => text.push_str(content),
            _ if content.trim().is_empty() => {}
            _ => self.push(Block::Assistant {
                text: content.trim_start().to_owned(),
                iteration,
            }),
        }
    }

    fn worker_done(&mut self, frame: &Value) {
        self.mark_worker_done(frame);
        // 办公室成员（`instance_id` 以 `team:` 开头）要负责人定夺或没做完：另起一行说清楚。
        if let Some(block) = crate::team_gate::member_note(frame) {
            self.push(block);
        }
    }

    fn mark_worker_done(&mut self, frame: &Value) {
        let id = field(frame, "worker_id");
        let ok = frame.get("success").and_then(Value::as_bool) != Some(false);
        for block in self.blocks.iter_mut().rev() {
            if let Block::Subagent {
                id: bid,
                started,
                outcome,
                ..
            } = block
            {
                if bid == id && outcome.is_none() {
                    *outcome = Some((ok, started.elapsed().as_secs()));
                    return;
                }
            }
        }
    }

    /// 撤回某次迭代的正文和思考（`attempt` 时连工具行一起），原位置留一行「模型重新作答」。
    fn retract(&mut self, iteration: &str, scope: &str) {
        let start = self.turn_start.min(self.blocks.len());
        let hit = |b: &Block| match b {
            Block::Assistant { iteration: it, .. } | Block::Thinking { iteration: it, .. } => {
                it == iteration
            }
            Block::Tool(t) => scope == RETRACT_ATTEMPT && t.iteration == iteration,
            _ => false,
        };
        let Some(first) = self.blocks[start..].iter().position(hit) else {
            return;
        };
        let mut tail: Vec<Block> = self.blocks.split_off(start);
        tail.retain(|b| !hit(b));
        tail.insert(first.min(tail.len()), Block::Retracted);
        self.blocks.extend(tail);
    }

    /// 这一轮有没有还在动的东西。
    #[cfg(test)]
    pub fn has_running(&self) -> bool {
        let start = self.turn_start.min(self.blocks.len());
        self.blocks[start..].iter().any(|b| {
            matches!(b, Block::Tool(t) if t.state == ToolState::Running)
                || matches!(b, Block::Thinking { secs: None, .. })
                || matches!(b, Block::Subagent { outcome: None, .. })
        })
    }
}

#[cfg(test)]
mod tests;
