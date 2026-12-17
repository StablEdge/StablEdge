//! 草稿 ⇄ 任务中心（前端 `taskDefinitionPersist.ts` 与 `chatTaskDraft.ts` 的保存 / 载入）。
//!
//! 落盘顺序同图形版：元信息校验 → 冲突检查 → 脚本源码换规范文件名 → 图换形 → 存定义。
//! 存储与校验都走 1a 的 `task_storage::core`，这里不另写一份。

use chrono::DateTime;
use serde_json::Value;

use super::codes::{OpError, OpResult, TASK_GRAPH_OP_CONFLICT, TASK_GRAPH_OP_INVALID};
use super::constants::{config_keys, node_types, schedule, text_keys};
use super::convert::{flow_to_task_graph, task_graph_to_flow};
use super::draft::{display_name, now_iso};
use super::draft_types::{ChatTaskDraft, FlowNode, TaskMeta};
use super::messages;
use crate::commands::scope_guard::require_current_scope;
use crate::commands::task_storage::core;
use crate::commands::task_storage::types::{
    ScriptRuntime, TaskDefinition, TaskSchedule, TaskScheduleKind, TASK_SCHEMA_VERSION,
};
use crate::host::context::HostContext;
use crate::state::AccountScopeToken;
use crate::task_sched::monthly::{is_monthly_expr, parse_monthly};
use crate::task_sched::thread::constants::THREAD_SCHEDULE_FALLBACK_TIMEZONE;

/// 元信息校验失败的文案（`tasks` 命名空间，同 `validateTaskMeta`）。
const NAME_REQUIRED: &str = "tasks:error.nameRequired";
const INTERVAL_INVALID: &str = "tasks:error.intervalInvalid";
const MONTHLY_INVALID: &str = "tasks:error.monthlyInvalid";
const DAILY_INVALID: &str = "tasks:error.dailyInvalid";
/// 作用域守卫的操作名（出现在「账号切换期间禁止写入（…）」里）。
const SCOPE_OPERATION: &str = "task_save";
const TIME_SEPARATOR: char = ':';
const DIGIT_MIN: char = '0';
const HOUR_TENS_LOW: [char; 2] = ['0', '1'];
const HOUR_TENS_HIGH: char = '2';
const HOUR_UNITS_HIGH_MAX: char = '3';
const MINUTE_TENS_MAX: char = '5';

/// 保存后的草稿和落盘的定义。
pub(crate) struct Saved {
    pub draft: ChatTaskDraft,
    pub definition: TaskDefinition,
}

/// `DAILY_EXPR_RE = /^([01]?\d|2[0-3]):[0-5]\d$/`。
fn is_daily_expr(expr: &str) -> bool {
    let Some((hour, minute)) = expr.split_once(TIME_SEPARATOR) else {
        return false;
    };
    let hour: Vec<char> = hour.chars().collect();
    let minute: Vec<char> = minute.chars().collect();
    let hour_ok = match hour.as_slice() {
        [unit] => unit.is_ascii_digit(),
        [tens, unit] if HOUR_TENS_LOW.contains(tens) => unit.is_ascii_digit(),
        [tens, unit] => *tens == HOUR_TENS_HIGH && (DIGIT_MIN..=HOUR_UNITS_HIGH_MAX).contains(unit),
        _ => false,
    };
    let minute_ok = matches!(
        minute.as_slice(),
        [tens, unit] if (DIGIT_MIN..=MINUTE_TENS_MAX).contains(tens) && unit.is_ascii_digit()
    );
    hour_ok && minute_ok
}

/// 间隔分钟数：`Number(expr.trim())` 是正整数。
fn is_interval_expr(expr: &str) -> bool {
    expr.trim()
        .parse::<f64>()
        .is_ok_and(|minutes| minutes.is_finite() && minutes.fract() == 0.0 && minutes > 0.0)
}

/// 元信息校验（`validateTaskMeta`）：返回失败的文案键。
pub(crate) fn invalid_meta_key(meta: &TaskMeta) -> Option<&'static str> {
    if meta.name.trim().is_empty() {
        return Some(NAME_REQUIRED);
    }
    match meta.schedule_kind.as_str() {
        schedule::INTERVAL if !is_interval_expr(&meta.schedule_expr) => Some(INTERVAL_INVALID),
        schedule::DAILY if is_monthly_expr(&meta.schedule_expr) => {
            parse_monthly(&meta.schedule_expr)
                .is_none()
                .then_some(MONTHLY_INVALID)
        }
        schedule::DAILY if !is_daily_expr(meta.schedule_expr.trim()) => Some(DAILY_INVALID),
        _ => None,
    }
}

/// 本机 IANA 时区（`Intl.DateTimeFormat().resolvedOptions().timeZone`）。
fn local_timezone() -> String {
    iana_time_zone::get_timezone()
        .ok()
        .filter(|name| name.parse::<chrono_tz::Tz>().is_ok())
        .unwrap_or_else(|| THREAD_SCHEDULE_FALLBACK_TIMEZONE.to_owned())
}

fn meta_to_schedule(meta: &TaskMeta) -> Option<TaskSchedule> {
    let kind = match meta.schedule_kind.as_str() {
        schedule::INTERVAL => TaskScheduleKind::Interval,
        schedule::DAILY => TaskScheduleKind::Daily,
        _ => return None,
    };
    Some(TaskSchedule {
        kind,
        expr: meta.schedule_expr.trim().to_owned(),
        timezone: local_timezone(),
    })
}

/// 写操作签当前账号的作用域令牌；账号切换中拿不到时报守卫的错。
fn scope_token(ctx: &HostContext) -> OpResult<AccountScopeToken> {
    let state = ctx.state();
    state.issue_account_scope_token().ok_or_else(|| {
        require_current_scope(state, None, SCOPE_OPERATION)
            .err()
            .map_or_else(
                || messages::localized(TASK_GRAPH_OP_INVALID, text_keys::BUILDER_FAILED),
                OpError::from,
            )
    })
}

/// 任务中心里的版本比草稿上次保存的新：拒绝覆盖（`assertNotEditedElsewhere`）。读不到（已删）按新任务存。
async fn assert_not_edited_elsewhere(ctx: &HostContext, draft: &ChatTaskDraft) -> OpResult<()> {
    let Some(saved_at) = draft.saved_at.as_deref() else {
        return Ok(());
    };
    let Ok(stored) = core::load_definition(ctx, &draft.task_id).await else {
        return Ok(());
    };
    let newer = match (
        DateTime::parse_from_rfc3339(&stored.updated_at),
        DateTime::parse_from_rfc3339(saved_at),
    ) {
        (Ok(stored_at), Ok(saved_at)) => stored_at > saved_at,
        _ => false,
    };
    if newer {
        return Err(messages::localized(
            TASK_GRAPH_OP_CONFLICT,
            text_keys::CONFLICT,
        ));
    }
    Ok(())
}

/// `String(cfg.sourceDraft ?? "")`。
fn source_text(node: &FlowNode) -> String {
    match node.data.config.get(config_keys::SOURCE_DRAFT) {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(text)) => text.clone(),
        Some(other) => other.to_string(),
    }
}

fn script_runtime(node: &FlowNode) -> ScriptRuntime {
    let runtime = node
        .data
        .config
        .get(config_keys::RUNTIME)
        .and_then(Value::as_str);
    if runtime == Some(config_keys::RUNTIME_NODE) {
        ScriptRuntime::Node
    } else {
        ScriptRuntime::Python
    }
}

/// 脚本节点的源码存成规范文件名，回填 `scriptFile`。
async fn save_scripts(
    ctx: &HostContext,
    task_id: &str,
    nodes: &[FlowNode],
    token: &AccountScopeToken,
) -> OpResult<Vec<FlowNode>> {
    let mut resolved = Vec::with_capacity(nodes.len());
    for node in nodes {
        let mut node = node.clone();
        if node.data.node_type == node_types::SCRIPT {
            let content = source_text(&node);
            let runtime = script_runtime(&node);
            let file = core::save_script(ctx, task_id, &node.id, runtime, &content, token).await?;
            node.data
                .config
                .insert(config_keys::SCRIPT_FILE.into(), Value::from(file));
        }
        resolved.push(node);
    }
    Ok(resolved)
}

/// 草稿存为任务中心的任务（`saveChatTaskDraft`）；没起名用显示名，免得卡在元信息校验上。
pub(crate) async fn save_draft(ctx: &HostContext, draft: &ChatTaskDraft) -> OpResult<Saved> {
    assert_not_edited_elsewhere(ctx, draft).await?;
    let mut meta = draft.meta.clone();
    if meta.name.trim().is_empty() {
        meta.name = display_name(draft);
    }
    if let Some(key) = invalid_meta_key(&meta) {
        return Err(messages::localized(TASK_GRAPH_OP_INVALID, key));
    }
    let token = scope_token(ctx)?;
    let nodes = save_scripts(ctx, &draft.task_id, &draft.nodes, &token).await?;
    let schedule = meta_to_schedule(&meta);
    let definition = TaskDefinition {
        schema_version: TASK_SCHEMA_VERSION,
        id: draft.task_id.clone(),
        name: meta.name.trim().to_owned(),
        description: meta.description.trim().to_owned(),
        // 没有定时恒为 false；定时任务按开关。
        enabled: schedule.is_some() && meta.enabled,
        schedule,
        workspace: draft.workspace.clone(),
        graph: flow_to_task_graph(&nodes, &draft.edges)?,
        created_at: draft.created_at.clone(),
        updated_at: now_iso(),
    };
    let definition = core::save_definition(ctx, &definition, &token).await?;
    let mut saved = draft.clone();
    saved.meta = meta;
    saved.nodes = nodes;
    saved.saved_at = Some(definition.updated_at.clone());
    saved.dirty = false;
    Ok(Saved {
        draft: saved,
        definition,
    })
}

/// 任务中心已存的任务载入为草稿（视为已保存、无改动）；脚本节点回读源码到 `sourceDraft`。
pub(crate) async fn load_from_center(ctx: &HostContext, task_id: &str) -> OpResult<ChatTaskDraft> {
    let definition = core::load_definition(ctx, task_id).await?;
    let (mut nodes, edges) = task_graph_to_flow(&definition.graph);
    for node in nodes
        .iter_mut()
        .filter(|n| n.data.node_type == node_types::SCRIPT)
    {
        let file = node
            .data
            .config
            .get(config_keys::SCRIPT_FILE)
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        if file.is_empty() {
            continue;
        }
        let source = core::read_script(ctx, task_id, &file)?;
        node.data
            .config
            .insert(config_keys::SOURCE_DRAFT.into(), Value::from(source));
    }
    let meta = TaskMeta {
        name: definition.name.clone(),
        description: definition.description.clone(),
        schedule_kind: match definition.schedule.as_ref().map(|s| s.kind) {
            Some(TaskScheduleKind::Interval) => schedule::INTERVAL.to_owned(),
            Some(TaskScheduleKind::Daily) => schedule::DAILY.to_owned(),
            None => schedule::NONE.to_owned(),
        },
        schedule_expr: definition
            .schedule
            .as_ref()
            .map(|s| s.expr.clone())
            .unwrap_or_default(),
        enabled: definition.enabled,
    };
    Ok(ChatTaskDraft {
        task_id: task_id.to_owned(),
        created_at: definition.created_at.clone(),
        workspace: definition.workspace.clone(),
        saved_at: Some(definition.updated_at.clone()),
        dirty: false,
        nodes,
        edges,
        meta,
        extra: Default::default(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn meta(kind: &str, expr: &str) -> TaskMeta {
        TaskMeta {
            name: "n".into(),
            schedule_kind: kind.into(),
            schedule_expr: expr.into(),
            ..TaskMeta::default()
        }
    }

    #[test]
    fn daily_expr_matches_the_gui_pattern() {
        for ok in ["0:00", "9:05", "09:59", "19:30", "23:00"] {
            assert!(is_daily_expr(ok), "{ok}");
        }
        for bad in ["24:00", "9:60", "009:00", "9:5", "a:00", "", "12"] {
            assert!(!is_daily_expr(bad), "{bad}");
        }
    }

    #[test]
    fn meta_validation_keys_follow_validate_task_meta() {
        assert_eq!(invalid_meta_key(&TaskMeta::blank(" ")), Some(NAME_REQUIRED));
        assert_eq!(
            invalid_meta_key(&meta(schedule::INTERVAL, "0")),
            Some(INTERVAL_INVALID)
        );
        assert_eq!(
            invalid_meta_key(&meta(schedule::INTERVAL, "1.5")),
            Some(INTERVAL_INVALID)
        );
        assert_eq!(invalid_meta_key(&meta(schedule::INTERVAL, " 30 ")), None);
        assert_eq!(invalid_meta_key(&meta(schedule::DAILY, " 09:00 ")), None);
        assert_eq!(
            invalid_meta_key(&meta(schedule::DAILY, "25:00")),
            Some(DAILY_INVALID)
        );
        assert_eq!(
            invalid_meta_key(&meta(schedule::DAILY, "monthly:x")),
            Some(MONTHLY_INVALID)
        );
        assert_eq!(invalid_meta_key(&meta(schedule::NONE, "whatever")), None);
    }

    #[test]
    fn schedule_follows_kind_and_trims_expr() {
        assert!(meta_to_schedule(&meta(schedule::NONE, "")).is_none());
        let daily = meta_to_schedule(&meta(schedule::DAILY, " 09:00 ")).expect("daily");
        assert!(daily.kind == TaskScheduleKind::Daily);
        assert_eq!(daily.expr, "09:00");
        assert!(!daily.timezone.is_empty());
    }
}
