//! 把无界面轮次的 SSE 帧攒成"桌面端能渲染的那一轮"。
//!
//! 渠道对面只要结论，桌面端要的是完整过程。这两件事在同一条流里：`token` 是结论，
//! `thinking` / `tool_start` / `tool_result` 是过程。本模块只负责攒，不碰库也不碰网络，
//! 因此那条"哪些帧该落成哪种 segment"的规则可以被直接断言。
//!
//! 与前端 `streamHandlers` 的对应关系是刻意保持的：同名 `segType`、同样用 `toolCallId`
//! 给调用与结果配对。渠道对话和本机对话最终存进同一张表、由同一套组件渲染，形状对不上
//! 的地方就会表现为"这条对话在桌面端长得不一样"。

use crate::commands::storage::channel_threads::TurnSegment;

/// 单段工具入参 / 输出的存储上限。
///
/// 远端跑在无人值守下，一次 `file_read` 可能吐回整份文件；对话的 segment 数组是整条
/// 全量重写的，不设上限会让这条对话越写越慢，最后连打开都卡。截断只影响**记录**，模型
/// 那一侧看到的仍是 sidecar 给它的完整输出。
const MAX_TOOL_CONTENT_CHARS: usize = 8 * 1024;

/// 截断标记，与 `security::memory` 的写法保持一致。
const TRUNCATION_MARKER: &str = "\n[...truncated...]";

/// 文本每多出这么多字符就落一次库。
///
/// 存在的理由是"看得见在动"：远端一轮常跑一分钟以上，只在结束时写一次的话，这段时间
/// 桌面端除了转圈什么都没有。取 600 是个折中——一次全量重写这条对话的 JSON 才几毫秒，
/// 但按帧写（一帧几个字）就会把这点开销乘上几百倍。
const TEXT_FLUSH_CHARS: usize = 600;

/// 字数没攒够、但文本已经等了这么久，也落一次。
///
/// 流式回复靠这些快照往渠道推：只按字数的话，一段几百字的回答直到结束都不会有快照，
/// 对面就仍然是一次性收到全文。
const TEXT_FLUSH_AFTER: std::time::Duration = std::time::Duration::from_secs(1);

pub(crate) const SEG_THINKING: &str = "thinking";
pub(crate) const SEG_FINAL: &str = "assistant_final";
pub(crate) const SEG_TOOL_CALL: &str = "tool_call";
pub(crate) const SEG_TOOL_RESULT: &str = "tool_result";

/// 一轮 assistant 的过程，边收边长。
#[derive(Default)]
pub(crate) struct TurnTranscript {
    segments: Vec<TurnSegment>,
    /// 自上次落库以来新增的文本量。
    dirty_chars: usize,
    /// 自上次落库以来第一段新文本到达的时刻。
    dirty_since: Option<std::time::Instant>,
    /// 有结构性变化（新工具卡片 / 工具结果）待落库。
    structural: bool,
    /// 帧里没带 call id 时用来编号的计数器。
    synthetic_calls: usize,
    /// 最近一帧带的 `model_iteration_id`（前端 `currentModelIterationId`）：文本与工具调用都打上，
    /// 后台压缩的切点可能指向本轮某次迭代（`headless_compact`）。
    iteration: Option<String>,
}

impl TurnTranscript {
    /// 记下这一帧所属的模型迭代；不带的帧沿用上一次的。
    pub(crate) fn note_iteration(&mut self, event: &serde_json::Value) {
        if let Some(id) = event
            .get("model_iteration_id")
            .and_then(serde_json::Value::as_str)
            .filter(|id| !id.is_empty())
        {
            self.iteration = Some(id.to_owned());
        }
    }

    /// 追加一段流式文本。同一次迭代里连续同类文本并进同一段，与前端合帧后的结果一致。
    pub(crate) fn push_text(&mut self, seg_type: &'static str, content: &str) {
        if content.is_empty() {
            return;
        }
        match self.segments.last_mut() {
            Some(last)
                if last.seg_type == seg_type
                    && last.tool_call_id.is_none()
                    && last.model_iteration_id == self.iteration =>
            {
                last.content.push_str(content)
            }
            _ => {
                // `created_at` 私有、只由构造函数定，所以先构造再补字段，不用结构体更新语法。
                let mut segment = TurnSegment::text(seg_type, content.to_owned());
                segment.model_iteration_id = self.iteration.clone();
                self.segments.push(segment);
            }
        }
        self.dirty_chars += content.chars().count();
        self.dirty_since.get_or_insert_with(std::time::Instant::now);
    }

    /// 一次工具调用。同一个 `call_id` 再来一次只更新入参，不再插一张卡片。
    ///
    /// `call_id` 可缺：sidecar 不保证每个 `tool_start` 都带 id，缺了就自编一个，让这次
    /// 调用至少还能和它自己的结果配上对。
    pub(crate) fn push_tool_call(&mut self, call_id: Option<&str>, tool_name: &str, input: &str) {
        let call_id = match call_id {
            Some(id) if !id.is_empty() => id.to_owned(),
            _ => self.next_synthetic_call(),
        };
        let content = clamp(input);
        if let Some(existing) = self.segments.iter_mut().find(|segment| {
            segment.seg_type == SEG_TOOL_CALL && segment.tool_call_id.as_deref() == Some(&*call_id)
        }) {
            existing.content = content;
            if !tool_name.is_empty() {
                existing.tool_name = Some(tool_name.to_owned());
            }
        } else {
            let mut segment =
                TurnSegment::tool(SEG_TOOL_CALL, content, tool_name.to_owned(), call_id);
            segment.model_iteration_id = self.iteration.clone();
            self.segments.push(segment);
        }
        self.structural = true;
    }

    /// 一次工具结果。缺 `call_id` 时挂到最近一次还没有结果的调用上——工具在一轮里是顺序
    /// 完成的，"最近的未结项"就是它。
    pub(crate) fn push_tool_result(
        &mut self,
        call_id: Option<&str>,
        tool_name: &str,
        output: &str,
    ) {
        let call_id = match call_id {
            Some(id) if !id.is_empty() => id.to_owned(),
            _ => self
                .pending_call_id()
                .unwrap_or_else(|| self.next_synthetic_call()),
        };
        self.segments.push(TurnSegment::tool(
            SEG_TOOL_RESULT,
            clamp(output),
            tool_name.to_owned(),
            call_id,
        ));
        self.structural = true;
    }

    /// 插一段现成的段（轮中送达，见 `headless_midround`）。结构性变化，立刻落库。
    pub(crate) fn push_segment(&mut self, segment: TurnSegment) {
        self.segments.push(segment);
        self.structural = true;
    }

    /// 就地改已有的段（方案卡状态、待办合并，见 `headless_plan`）。按结构性变化记，立刻落库。
    pub(crate) fn edit_segments(&mut self) -> &mut Vec<TurnSegment> {
        self.structural = true;
        &mut self.segments
    }

    /// 最近一次还没有结果的调用 id。
    fn pending_call_id(&self) -> Option<String> {
        let answered: Vec<&str> = self
            .segments
            .iter()
            .filter(|segment| segment.seg_type == SEG_TOOL_RESULT)
            .filter_map(|segment| segment.tool_call_id.as_deref())
            .collect();
        self.segments
            .iter()
            .rev()
            .filter(|segment| segment.seg_type == SEG_TOOL_CALL)
            .filter_map(|segment| segment.tool_call_id.as_deref())
            .find(|id| !answered.contains(id))
            .map(str::to_owned)
    }

    fn next_synthetic_call(&mut self) -> String {
        self.synthetic_calls += 1;
        format!("call-{}", self.synthetic_calls)
    }

    /// 现在值得写一次库吗。
    pub(crate) fn should_flush(&self) -> bool {
        self.structural
            || self.dirty_chars >= TEXT_FLUSH_CHARS
            || self
                .dirty_since
                .is_some_and(|since| since.elapsed() >= TEXT_FLUSH_AFTER)
    }

    pub(crate) fn mark_flushed(&mut self) {
        self.structural = false;
        self.dirty_chars = 0;
        self.dirty_since = None;
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.segments.is_empty()
    }

    pub(crate) fn segments(&self) -> &[TurnSegment] {
        &self.segments
    }

    /// 发回渠道的那段文本：只取最终回复，`max_chars` 之后的丢掉。
    ///
    /// 思考与工具输出被排除在外不是为了省字数，而是它们本就不该发给对面的人。
    pub(crate) fn reply(&self, max_chars: usize) -> String {
        let mut reply = String::new();
        for segment in self
            .segments
            .iter()
            .filter(|segment| segment.seg_type == SEG_FINAL)
        {
            let remaining = max_chars.saturating_sub(reply.chars().count());
            if remaining == 0 {
                break;
            }
            reply.extend(segment.content.chars().take(remaining));
        }
        reply
    }
}

fn clamp(content: &str) -> String {
    if content.chars().count() <= MAX_TOOL_CONTENT_CHARS {
        return content.to_owned();
    }
    let mut clamped: String = content.chars().take(MAX_TOOL_CONTENT_CHARS).collect();
    clamped.push_str(TRUNCATION_MARKER);
    clamped
}

#[cfg(test)]
#[path = "headless_transcript_tests.rs"]
mod tests;
