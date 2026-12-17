//! 工具行：开始、结果、等确认，以及一轮结束时合成工具组。

use std::time::Instant;

use serde_json::Value;

use super::{call_id, field, Block, Tool, ToolState, Transcript};
use crate::summary::{parse_input, result_line, tool_summary};

/// 工具结果行最长多少格。
const RESULT_MAX: usize = 160;

impl Transcript {
    fn tool_mut(&mut self, id: &str) -> Option<&mut Tool> {
        let start = self.turn_start.min(self.blocks.len());
        self.blocks[start..].iter_mut().rev().find_map(|b| match b {
            Block::Tool(t) if !id.is_empty() && t.call_id == id => Some(t),
            _ => None,
        })
    }

    fn new_tool(&mut self, id: String, name: String, summary: String, state: ToolState) {
        self.push(Block::Tool(Tool {
            call_id: id,
            name,
            summary,
            state,
            result: None,
            started: Instant::now(),
            elapsed: None,
            iteration: String::new(),
            awaiting_start: false,
        }));
    }

    /// 审批帧先建的、同名、还没认领调用 id 的那一行（最近的一个）。
    fn unclaimed(&mut self, name: &str) -> Option<&mut Tool> {
        let start = self.turn_start.min(self.blocks.len());
        self.blocks[start..].iter_mut().rev().find_map(|b| match b {
            Block::Tool(t) if t.awaiting_start && t.name == name => Some(t),
            _ => None,
        })
    }

    pub(super) fn tool_start(&mut self, frame: &Value, iteration: String) -> usize {
        self.close_thinking();
        let id = call_id(frame);
        let name = field(frame, "tool").to_owned();
        if let Some(tool) = self.tool_mut(&id) {
            tool.state = ToolState::Running;
            tool.started = Instant::now();
            tool.iteration = iteration;
            return 0;
        }
        // 审批过的调用：认领审批帧建的那一行，不另起一行（审批帧不计次数，这里计）。
        if let Some(tool) = self.unclaimed(&name) {
            tool.call_id = id;
            tool.awaiting_start = false;
            tool.state = ToolState::Running;
            tool.started = Instant::now();
            tool.iteration = iteration;
            return 1;
        }
        let input = parse_input(frame.get("input").unwrap_or(&Value::Null));
        let summary = tool_summary(&name, &input);
        self.new_tool(id, name, summary, ToolState::Running);
        if let Some(Block::Tool(t)) = self.blocks.last_mut() {
            t.iteration = iteration;
        }
        1
    }

    pub(super) fn tool_result(&mut self, frame: &Value) -> usize {
        let failed = frame.get("success").and_then(Value::as_bool) == Some(false)
            || frame.get("executed").and_then(Value::as_bool) == Some(false);
        let state = if failed {
            ToolState::Failed
        } else {
            ToolState::Ok
        };
        let output = field(frame, "output");
        // 办公室负责人的团队工具：结果翻成人话（团队版 `team::feed`），其余取第一行。
        let result = crate::team_gate::team_result_line(field(frame, "tool"), output)
            .or_else(|| Some(result_line(output, RESULT_MAX)));
        let id = call_id(frame);
        if let Some(tool) = self.tool_mut(&id) {
            tool.state = state;
            tool.elapsed = Some(tool.started.elapsed());
            tool.result = result;
            tool.retitle(output);
            return 0;
        }
        // 没执行的调用只有这一帧；被拒绝的就落在审批帧建的那一行上。
        if let Some(tool) = self.unclaimed(field(frame, "tool")) {
            tool.call_id = id;
            tool.awaiting_start = false;
            tool.state = state;
            tool.elapsed = Some(tool.started.elapsed());
            tool.result = result;
            tool.retitle(output);
            return 1;
        }
        self.new_tool(id, field(frame, "tool").to_owned(), String::new(), state);
        if let Some(Block::Tool(t)) = self.blocks.last_mut() {
            t.result = result;
        }
        1
    }

    pub(super) fn tool_waiting(&mut self, frame: &Value) {
        self.close_thinking();
        let id = call_id(frame);
        if let Some(tool) = self.tool_mut(&id) {
            tool.state = ToolState::Waiting;
            return;
        }
        let name = field(frame, "tool_name").to_owned();
        let summary = tool_summary(&name, &parse_input(&frame["tool_input"]));
        self.new_tool(id, name, summary, ToolState::Waiting);
        if let Some(Block::Tool(t)) = self.blocks.last_mut() {
            t.awaiting_start = true;
        }
    }

    /// 审批答完：等确认的工具行回到运行中（拒绝的会再收到一帧未执行的结果）。
    pub fn resume_waiting(&mut self) {
        let start = self.turn_start.min(self.blocks.len());
        for block in &mut self.blocks[start..] {
            if let Block::Tool(t) = block {
                if t.state == ToolState::Waiting {
                    t.state = ToolState::Running;
                }
            }
        }
    }

    /// 一轮结束：收起思考，把这一轮成功的工具行合成一行。返回这一轮工具调用次数。
    pub fn end_turn(&mut self) -> usize {
        self.close_thinking();
        let start = self.turn_start.min(self.blocks.len());
        let total = self.blocks[start..]
            .iter()
            .filter(|b| matches!(b, Block::Tool(_)))
            .count();
        let ok: Vec<usize> = (start..self.blocks.len())
            .filter(|&i| matches!(&self.blocks[i], Block::Tool(t) if t.state == ToolState::Ok))
            .collect();
        if ok.len() >= 2 {
            let tools: Vec<Tool> = ok
                .iter()
                .filter_map(|&i| match &self.blocks[i] {
                    Block::Tool(t) => Some(t.clone()),
                    _ => None,
                })
                .collect();
            for &i in ok.iter().rev() {
                self.blocks.remove(i);
            }
            // 默认展不展开跟偏好走；历史回放也逐轮走这里。
            let group = Block::ToolGroup {
                tools,
                expanded: self.expand_groups,
            };
            self.blocks.insert(ok[0], group);
        }
        total
    }

    /// 「展开所有执行过程」的偏好：记下新的默认值，已有的工具组（含历史轮）一并改成它。返回变没变；
    /// 没变时不动已有的组（Ctrl+O 临时的展开 / 收起留着，重连、自己写完的回声不打乱它们）。
    pub fn set_expand_default(&mut self, on: bool) -> bool {
        if self.expand_groups == on {
            return false;
        }
        self.expand_groups = on;
        for block in &mut self.blocks {
            if let Block::ToolGroup { expanded, .. } = block {
                *expanded = on;
            }
        }
        true
    }

    /// `Ctrl+O`：展开 / 收起最近一个工具组（只是临时的，不写偏好）。
    pub fn toggle_last_group(&mut self) -> bool {
        for block in self.blocks.iter_mut().rev() {
            if let Block::ToolGroup { expanded, .. } = block {
                *expanded = !*expanded;
                return true;
            }
        }
        false
    }
}

impl Tool {
    /// 负责人验收行开始时只有卡片 id：结果里带了标题就换成标题（团队版 `team::feed::retitle`；历史回放同用）。
    pub fn retitle(&mut self, output: &str) {
        if let Some(summary) = crate::team_gate::team_retitle(&self.name, &self.summary, output) {
            self.summary = summary;
        }
    }
}
