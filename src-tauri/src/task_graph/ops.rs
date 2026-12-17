//! 一次 `task_graph_op` 的执行（前端 `chat/chatTaskGraphOps.ts::runOperation` 的 Rust 版）。
//!
//! 一个会话可管理多个任务（`task_list` / `task_new` / `task_open`），`graph_*` 作用于当前任务。
//! 草稿写进 [`DraftBook`]，写过的那份随结果交给调用方去落会话段（`written`）；试运行先存盘、
//! 写草稿，运行失败时草稿照样已写（同图形版）。sidecar 逐个等结果，同一会话的操作天然串行。

use serde_json::{json, Map, Value};

use super::applier::{self, record_arg, snapshot, str_arg};
use super::codes::{OpError, OpResult, TASK_GRAPH_OP_NODE_NOT_FOUND, TASK_GRAPH_OP_UNKNOWN};
use super::constants::{args as arg, ops, text_keys};
use super::draft::{blank_draft, display_name, now_ms, DraftBook};
use super::draft_types::ChatTaskDraft;
use super::messages;
use super::persist;
use super::run;
use crate::commands::task_storage::core;
use crate::host::context::HostContext;

/// 一次操作的结果；`written` 是这次写过的草稿（失败也可能有，试运行先存后跑）。
pub(crate) struct OpOutcome {
    pub written: Option<ChatTaskDraft>,
    pub result: OpResult<Value>,
}

impl OpOutcome {
    fn plain(result: OpResult<Value>) -> Self {
        Self {
            written: None,
            result,
        }
    }

    fn wrote(draft: ChatTaskDraft, result: OpResult<Value>) -> Self {
        Self {
            written: Some(draft),
            result,
        }
    }
}

/// `{task_id, name, graph}`（`taskResult`）。
fn task_result(draft: &ChatTaskDraft) -> Value {
    json!({"task_id": draft.task_id, "name": display_name(draft), "graph": snapshot(draft)})
}

/// 本会话各任务草稿的摘要（最近的在前）；`task_list` 与终端桥 `task.draft.list` 同用。
pub(crate) fn draft_list(book: &DraftBook) -> Vec<Value> {
    book.drafts()
        .iter()
        .map(|draft| {
            json!({
                "task_id": draft.task_id,
                "name": display_name(draft),
                "saved": draft.saved_at.is_some(),
                "dirty": draft.dirty,
                "node_count": draft.nodes.len(),
            })
        })
        .collect()
}

fn list_tasks(ctx: &HostContext, book: &DraftBook) -> Value {
    let center: Vec<Value> = core::list_items(ctx)
        .inspect_err(
            |error| tracing::warn!(code = %error.code, "task_list: task center unreadable"),
        )
        .unwrap_or_default()
        .into_iter()
        .map(|task| json!({"task_id": task.id, "name": task.name, "enabled": task.enabled}))
        .collect();
    json!({
        "current_task_id": book.current().map(|draft| draft.task_id.clone()),
        "drafts": draft_list(book),
        "task_center": center,
    })
}

/// 「找不到这个任务」（`chatDraft.taskNotFound`）；终端桥取草稿时同用。
pub(crate) fn task_not_found() -> OpError {
    messages::localized(TASK_GRAPH_OP_NODE_NOT_FOUND, text_keys::TASK_NOT_FOUND)
}

async fn open_task(ctx: &HostContext, book: &mut DraftBook, task_id: &str) -> OpOutcome {
    if task_id.is_empty() {
        return OpOutcome::plain(Err(task_not_found()));
    }
    let draft = match book.get(task_id).cloned() {
        Some(draft) => draft,
        None => match persist::load_from_center(ctx, task_id).await {
            Ok(draft) => draft,
            Err(_) => return OpOutcome::plain(Err(task_not_found())),
        },
    };
    book.write(draft.clone());
    let result = task_result(&draft);
    OpOutcome::wrote(draft, Ok(result))
}

fn current_or_blank(book: &DraftBook) -> ChatTaskDraft {
    book.current().cloned().unwrap_or_else(|| blank_draft(""))
}

async fn run_task(ctx: &HostContext, book: &mut DraftBook, thread_id: &str) -> OpOutcome {
    let saved = match persist::save_draft(ctx, &current_or_blank(book)).await {
        Ok(saved) => saved,
        Err(error) => return OpOutcome::plain(Err(error)),
    };
    book.write(saved.draft.clone());
    let result = run::run_saved(ctx, thread_id, &saved.definition)
        .await
        .map(|record| run::summarize(&record));
    OpOutcome::wrote(saved.draft, result)
}

fn run_result(
    ctx: &HostContext,
    book: &DraftBook,
    thread_id: &str,
    args: &Map<String, Value>,
) -> OpResult<Value> {
    let missing = || messages::localized(TASK_GRAPH_OP_NODE_NOT_FOUND, text_keys::NO_RUN_RESULT);
    let task_id = book
        .current()
        .map(|draft| draft.task_id.clone())
        .ok_or_else(missing)?;
    let record = run::last_run(ctx, thread_id, &task_id)?;
    let node_id = Some(str_arg(args, arg::NODE_ID)).filter(|id| !id.is_empty());
    Ok(run::detail(&record, node_id))
}

/// 改图操作套在当前任务（没有就新起一份空白）上；改了图才写草稿，存过的标脏。
fn apply_graph(book: &mut DraftBook, operation: &str, args: &Map<String, Value>) -> OpOutcome {
    let draft = current_or_blank(book);
    match applier::apply(&draft, operation, args, now_ms()) {
        Ok(applied) => match applied.draft {
            Some(mut next) => {
                next.dirty = draft.saved_at.is_some();
                book.write(next.clone());
                OpOutcome::wrote(next, Ok(applied.result))
            }
            None => OpOutcome::plain(Ok(applied.result)),
        },
        Err(error) => OpOutcome::plain(Err(error)),
    }
}

/// 执行一次操作。`thread_id` 用来记试运行。
pub(crate) async fn run_operation(
    ctx: &HostContext,
    book: &mut DraftBook,
    thread_id: &str,
    operation: &str,
    args: &Map<String, Value>,
) -> OpOutcome {
    match operation {
        "" => OpOutcome::plain(Err(OpError::new(
            TASK_GRAPH_OP_UNKNOWN,
            messages::render(text_keys::BUILDER_FAILED, &[]),
        ))),
        ops::TASK_LIST => OpOutcome::plain(Ok(list_tasks(ctx, book))),
        ops::TASK_NEW => {
            let draft = blank_draft(str_arg(args, arg::NAME).trim());
            book.write(draft.clone());
            let result = task_result(&draft);
            OpOutcome::wrote(draft, Ok(result))
        }
        ops::TASK_OPEN => open_task(ctx, book, str_arg(args, arg::TASK_ID)).await,
        ops::RUN_TASK => run_task(ctx, book, thread_id).await,
        ops::RUN_RESULT => OpOutcome::plain(run_result(ctx, book, thread_id, args)),
        _ => apply_graph(book, operation, args),
    }
}

/// 终端逐行显示一次操作用的参数：节点、端口、任务名等原样带上，节点类型补显示名，失败带错误文字。
pub(crate) fn summary_params(args: &Map<String, Value>, outcome: &OpOutcome) -> Map<String, Value> {
    const ECHOED: [&str; 8] = [
        arg::NODE_TYPE,
        arg::NODE_ID,
        arg::FROM_NODE,
        arg::FROM_PORT,
        arg::TO_NODE,
        arg::TO_PORT,
        arg::NAME,
        arg::TASK_ID,
    ];
    let mut params: Map<String, Value> = ECHOED
        .iter()
        .filter_map(|key| {
            let value = str_arg(args, key);
            (!value.is_empty()).then(|| ((*key).to_owned(), Value::from(value)))
        })
        .collect();
    let node_type = str_arg(args, arg::NODE_TYPE);
    if !node_type.is_empty() {
        params.insert(
            PARAM_LABEL.into(),
            Value::from(super::schema::node_label(node_type)),
        );
    }
    if !record_arg(args, arg::PATCH).is_empty() {
        let keys: Vec<String> = record_arg(args, arg::PATCH).keys().cloned().collect();
        params.insert(PARAM_KEYS.into(), Value::from(keys.join(", ")));
    }
    match &outcome.result {
        Ok(result) => {
            for (from, to) in RESULT_ECHOED {
                if let Some(value) = result.get(from).filter(|v| !v.is_null()) {
                    params.insert(to.to_owned(), value.clone());
                }
            }
        }
        Err(error) => {
            params.insert(PARAM_ERROR.into(), Value::from(error.message.clone()));
            params.insert(PARAM_CODE.into(), Value::from(error.code.clone()));
        }
    }
    if let Some(draft) = &outcome.written {
        params.insert(PARAM_TASK_NAME.into(), Value::from(display_name(draft)));
    }
    params
}

const PARAM_LABEL: &str = "label";
const PARAM_KEYS: &str = "keys";
const PARAM_ERROR: &str = "error";
const PARAM_CODE: &str = "code";
const PARAM_TASK_NAME: &str = "task_name";
/// 结果里带给终端的字段：（结果键，参数名）。试运行的 `summary` 已翻译。
const RESULT_ECHOED: [(&str, &str); 4] = [
    ("nodeId", arg::NODE_ID),
    ("edgeId", "edge_id"),
    ("status", "status"),
    ("summary", "summary"),
];
