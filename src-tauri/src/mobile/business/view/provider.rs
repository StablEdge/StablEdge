//! 宿主侧呈现提示的取数口：纯终端宿主没有前端，[`SegmentHints`] 的各项由这里按宿主界面语言算出来，
//! 规则与前端一致（标题 tool_title.rs、失败判定 tool_kinds.rs、审批详情 approval.rs、系统提示 notices.rs、
//! 提问摘要与来源 question_history.rs、图表降级 chart.rs）。
//!
//! 投影本身在没有提示时也会按同一套规则现算，所以 B1 不调这里也能得到同样的帧；这个函数给需要
//! 预先算好、缓存或覆盖提示的宿主用（例如只在段变化时重算）。

use std::collections::HashMap;

use super::approval::approval_detail;
use super::budget::{js_trim, str_of};
use super::chart::chart_text_for_mobile;
use super::messages::is_assistant_text;
use super::notices::notice_hint;
use super::question_history::{answer_summary, question_source_name};
use super::render_turns::{agent_turns, Body};
use super::tool_kinds::is_failed_tool_output;
use super::tool_title::tool_hint;
use super::types::{seg, SegmentHints, ThreadInput};
use super::{Segment, Texts};

const STATUS_PENDING: &str = "pending";

/// snapshot.ts `needOf`：仍在等待的审批段（只有它们发审批详情）。
fn pending_approval(segment: &Segment) -> bool {
    let status = str_of(segment.meta("status"));
    segment.seg_type == seg::TOOL_PERMISSION
        && !str_of(segment.meta("approvalId")).is_empty()
        && (status.is_empty() || status == STATUS_PENDING)
}

/// 不依赖工具轮次的各项：待审批段的 `approval`、系统提示段的 `notice`、提问段的摘要与来源、
/// 含图表块的 Agent 正文的 `text`（与去首尾空白的原文相同时不填，投影现算结果一样）。
fn fill_segment(hints: &mut HashMap<String, SegmentHints>, segment: &Segment, texts: Texts) {
    let mut hint = SegmentHints::default();
    if pending_approval(segment) {
        hint.approval = Some(approval_detail(&segment.metadata, texts));
    }
    hint.notice = notice_hint(segment, texts);
    if segment.seg_type == seg::ASK_QUESTION {
        hint.answer_summary = answer_summary(&segment.metadata, texts);
        hint.question_source =
            Some(question_source_name(&segment.metadata)).filter(|name| !name.is_empty());
    }
    if is_assistant_text(segment) {
        let trimmed = js_trim(&segment.content);
        hint.text = Some(chart_text_for_mobile(trimmed)).filter(|text| text != trimmed);
    }
    let filled = hint.approval.is_some()
        || hint.notice.is_some()
        || hint.answer_summary.is_some()
        || hint.question_source.is_some()
        || hint.text.is_some();
    if filled {
        let entry = hints.entry(segment.id.clone()).or_default();
        entry.approval = hint.approval;
        entry.notice = hint.notice;
        entry.answer_summary = hint.answer_summary;
        entry.question_source = hint.question_source;
        entry.text = hint.text;
    }
}

/// 一条对话里各段的提示：工具调用段（流式参数合并后以最后一个调用段的 id 为键）给 `tool`，
/// 输出判为失败的结果段给 `failed`，其余各项见 `fill_segment`。`workspace_root` 是当前项目根（TS `currentWorkspaceRoot()`，
/// 搜索摘要据此显示相对路径）。
pub fn segment_hints(
    thread: &ThreadInput,
    texts: Texts,
    workspace_root: Option<&str>,
) -> HashMap<String, SegmentHints> {
    let segments: Vec<Segment> = thread.segments.iter().map(Segment::from_value).collect();
    let mut hints: HashMap<String, SegmentHints> = HashMap::new();
    for turn in agent_turns(&segments, |_| false) {
        for part in &turn.parts {
            let Body::Tools(calls) = &part.body else {
                continue;
            };
            for call in calls {
                let hint = tool_hint(
                    &call.name,
                    &call.input,
                    call.output.as_deref(),
                    texts,
                    workspace_root,
                );
                hints.entry(call.hint_id.clone()).or_default().tool = Some(hint);
            }
        }
    }
    let results = segments
        .iter()
        .filter(|segment| segment.seg_type == seg::TOOL_RESULT);
    for segment in results.filter(|segment| is_failed_tool_output(&segment.content)) {
        hints.entry(segment.id.clone()).or_default().failed = true;
    }
    for segment in &segments {
        fill_segment(&mut hints, segment, texts);
    }
    hints
}
