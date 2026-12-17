//! 对话摘要、待处理项与项目列表：snapshot.ts `summarizeConversation` / `pickConversations` / `projectsOf`、
//! bridgeView.ts `summaryOf` / `currentView`；续跑卡与预发送队列在 resumable.rs。

use std::collections::HashSet;

use serde::Serialize;
use serde_json::Value;

use super::budget::{fit_in_order, json_bytes, one_line, str_of};
use super::decisions::decision_needs;
use super::message_parts::is_notice;
use super::messages::{is_assistant_text, is_user_message};
use super::needs::{need_of, timed_needs_of, NeedRecord};
use super::phase::{is_pending_approval_overdue, phase_of, Phase, PhaseGate};
use super::resumable::{queued_of, resumable_of, QueuedItem, Resumable};
use super::status_text::phone_status_text;
use super::types::{
    seg, BridgeInput, MobileFolder, CONVERSATIONS_BYTE_BUDGET, NEEDS_BYTE_BUDGET, PREVIEW_LIMIT,
    SNAPSHOT_CONVERSATION_LIMIT,
};
use super::Thread;

const STATUS_RUNNING: &str = "running";
const STATUS_FAILED: &str = "failed";
const STATUS_DONE: &str = "done";
/// `activity.context`（bridgeActivity.ts `MobileActivity.context`）。
const CONTEXT_KEY: &str = "context";
const DEFAULT_PROJECT_KIND: &str = "local";

/// 一条对话的摘要（bridgeView.ts `BridgeConversation`）；字段顺序与 TS 展开顺序一致。
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Conversation {
    pub id: String,
    pub project_id: Option<String>,
    pub title: String,
    pub updated_at: i64,
    pub status: &'static str,
    pub now: String,
    pub ask: Option<String>,
    pub last: String,
    pub waiting: bool,
    pub model_key: Option<String>,
    pub effort: Option<String>,
    pub mode: String,
    pub is_pinned: bool,
    pub folder_id: Option<String>,
    pub phase: Option<Phase>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub activity: Option<Value>,
    pub thread_safety_level: Value,
    pub thread_safety_source: Value,
    pub thread_safety_expires_at: Value,
    pub thread_safety_revision: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub artifacts: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resumable: Option<Resumable>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub queued: Option<Vec<QueuedItem>>,
}

/// 项目（snapshot.ts `MobileProject`）。
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Project {
    pub id: String,
    pub name: String,
    pub count: usize,
    pub kind: String,
    pub pinned: bool,
    pub folders: Vec<MobileFolder>,
}

/// bridgeView.ts `BridgeView`。
#[derive(Debug, Default)]
pub struct View {
    pub conversations: Vec<Conversation>,
    pub needs: Vec<NeedRecord>,
    pub needs_dropped: usize,
}

/// bridgeView.ts `folderIdOf`：归属的分组必须还在这条对话的项目里，否则按未分组。
fn folder_of(thread: &Thread<'_>, input: &BridgeInput) -> Option<String> {
    let project = thread.input.meta.workspace_uuid.as_deref()?;
    let folder = thread
        .input
        .folder_id
        .as_deref()
        .filter(|id| !id.is_empty())?;
    let mut folders = input
        .projects
        .iter()
        .filter(|p| p.id == project)
        .flat_map(|p| &p.folders);
    folders.any(|f| f.id == folder).then(|| folder.to_owned())
}

/// `activity`，有用量时写进它的 `context`（bridgeActivity.ts `activityOf`）。
fn activity_of(thread: &Thread<'_>) -> Option<Value> {
    let mut activity = thread.input.activity.clone()?;
    if let (Value::Object(map), Some(usage)) = (&mut activity, &thread.input.usage) {
        map.insert(CONTEXT_KEY.to_owned(), usage.clone());
    }
    Some(activity)
}

/// snapshot.ts `summarizeConversation` + bridgeView.ts `summaryOf`（phase 经 `gatePhase` 限流）。
pub fn summary_of(thread: &Thread<'_>, input: &BridgeInput, gate: &mut PhaseGate) -> Conversation {
    let data = thread.input;
    let streaming = data.streaming;
    let (mut ask, mut last, mut now): (Option<String>, String, String) =
        (None, String::new(), String::new());
    for segment in thread.segments.iter().rev() {
        if last.is_empty() && is_assistant_text(segment) {
            last = one_line(&segment.content, PREVIEW_LIMIT);
        }
        if ask.is_none() && is_user_message(segment) && !is_notice(thread, segment) {
            ask = Some(one_line(&segment.content, PREVIEW_LIMIT));
        }
        if now.is_empty() && streaming && segment.seg_type == seg::TOOL_CALL {
            let name = segment.tool_name.as_deref().filter(|name| !name.is_empty());
            now = name
                .unwrap_or_else(|| str_of(segment.meta("toolName")))
                .to_owned();
        }
        if !last.is_empty() && ask.is_some() && (!now.is_empty() || !streaming) {
            break;
        }
    }
    // bridgeView.ts `summaryOf`：在跑时状态行优先，先按宿主语言翻好（bridgeStatusText.ts）。
    let status_text = data.status_text.as_deref().filter(|text| !text.is_empty());
    if let Some(text) = status_text.filter(|_| streaming) {
        let line = one_line(&phone_status_text(Some(text), thread.texts), PREVIEW_LIMIT);
        if !line.is_empty() {
            now = line;
        }
    }
    let settings = &input.card_timeouts;
    let waiting = thread.segments.iter().any(|segment| {
        need_of(segment, thread).is_some()
            && !is_pending_approval_overdue(segment, settings, input.now)
    });
    let phase = gate.gate(
        thread.id(),
        phase_of(&thread.segments, streaming, waiting),
        input.now,
    );
    let status = if streaming {
        STATUS_RUNNING
    } else if data.error_notice.is_some() {
        STATUS_FAILED
    } else {
        STATUS_DONE
    };
    Conversation {
        id: thread.id().to_owned(),
        project_id: data.meta.workspace_uuid.clone(),
        title: data.meta.title.clone(),
        updated_at: data.meta.updated_at,
        status,
        now,
        ask,
        last,
        waiting,
        model_key: data.setting.model_key.clone(),
        effort: data.setting.effort.clone(),
        mode: data.setting.mode.clone(),
        is_pinned: data.meta.is_pinned,
        folder_id: folder_of(thread, input),
        phase,
        activity: activity_of(thread),
        thread_safety_level: data.safety.level.clone(),
        thread_safety_source: data.safety.source.clone(),
        thread_safety_expires_at: data.safety.expires_at.clone(),
        thread_safety_revision: data.safety.revision.clone(),
        artifacts: data.artifacts.clone(),
        resumable: resumable_of(thread),
        queued: queued_of(thread),
    }
}

/// bridgeView.ts `currentView`：待处理项（审批 / 提问在前、待确定在后）与要带的对话，都裁到字节预算内。
pub fn current_view(
    threads: &[Thread<'_>],
    input: &BridgeInput,
    gate: &mut PhaseGate,
    released: &mut HashSet<String>,
) -> View {
    let mut needs: Vec<NeedRecord> = Vec::new();
    let mut need_threads: HashSet<String> = HashSet::new();
    for thread in threads {
        let open = timed_needs_of(thread, &input.card_timeouts, released, input.now);
        if !open.is_empty() {
            need_threads.insert(thread.id().to_owned());
        }
        needs.extend(open);
    }
    // bridgeTimeout.ts `pruneReleased`：已经不在待处理里的卡片不用再记。
    let live: HashSet<&str> = needs.iter().map(|need| need.id.as_str()).collect();
    released.retain(|id| live.contains(id.as_str()));
    // bridgeDecisions.ts `currentDecisionNeeds(live)`：算好的原样透传，待答表现算（含镜像去重）。
    let given = input
        .needs
        .iter()
        .filter_map(|d| NeedRecord::from_decision(&d.need));
    let decisions: Vec<NeedRecord> = given
        .chain(decision_needs(&input.decision_items, &live))
        .collect();
    need_threads.extend(
        decisions
            .iter()
            .map(|decision| decision.conversation_id.clone()),
    );
    // snapshot.ts `pickConversations`：最近更新的 50 条，外加有待处理项、在跑、置顶的。
    let mut sorted: Vec<&Thread<'_>> = threads.iter().collect();
    sorted.sort_by(|a, b| b.input.meta.updated_at.cmp(&a.input.meta.updated_at));
    let picked = sorted.into_iter().enumerate().filter(|(index, thread)| {
        *index < SNAPSHOT_CONVERSATION_LIMIT
            || need_threads.contains(thread.id())
            || thread.input.streaming
            || thread.input.meta.is_pinned
    });
    let summaries: Vec<Conversation> = picked
        .map(|(_, thread)| summary_of(thread, input, gate))
        .collect();
    let must = |item: &Conversation| item.status == STATUS_RUNNING || item.waiting;
    let mut conversations = fit_in_order(
        summaries,
        CONVERSATIONS_BYTE_BUDGET,
        json_bytes::<Conversation>,
        must,
    );
    // 必留的对话本身超预算：从后往前去掉 activity，保证单帧不超限。
    for index in (0..conversations.len()).rev() {
        if json_bytes(&conversations) <= CONVERSATIONS_BYTE_BUDGET {
            break;
        }
        conversations[index].activity = None;
    }
    needs.extend(decisions);
    let total = needs.len();
    let fitted = fit_in_order(
        needs,
        NEEDS_BYTE_BUDGET,
        |need| json_bytes(&need.json),
        |_| false,
    );
    View {
        needs_dropped: total - fitted.len(),
        conversations,
        needs: fitted,
    }
}

/// snapshot.ts `projectsOf` + bridgeOrganize.ts `currentProjects`：不含已归档项目；条数按全部对话数。
pub fn projects_of(input: &BridgeInput) -> Vec<Project> {
    let visible = input.projects.iter().filter(|project| !project.archived);
    visible
        .map(|project| Project {
            id: project.id.clone(),
            name: project.name.clone(),
            count: input
                .threads
                .iter()
                .filter(|thread| thread.meta.workspace_uuid.as_deref() == Some(project.id.as_str()))
                .count(),
            kind: project
                .kind
                .clone()
                .filter(|kind| !kind.is_empty())
                .unwrap_or_else(|| DEFAULT_PROJECT_KIND.to_owned()),
            pinned: project.pinned,
            folders: project.folders.clone(),
        })
        .collect()
}
