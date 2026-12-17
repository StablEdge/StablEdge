//! 派待办给同事（`task_dispatch_confirm`）：题面、本人改的字段、逐人执行与回执。
//!
//! 照图形版 `entities/chat/taskDispatchConfirmKind.ts` 与 `features/issues/agent-dispatch/dispatchRun.ts`：
//! - 题面：`title` 去空白后不能为空；`colleagues` 最多取前 [`COLLEAGUES_MAX`] 位，`name` / `user_uuid`
//!   去空白，两者都空的丢掉；`due_at` / `priority` 不是整数按没有。
//! - 执行：逐人先按「自己」建任务，再改派给这位同事（截止换成带本机偏移的 ISO）；一人失败不影响下一人。
//! - 回执：`[{name, result, issue_id?, code?}]`；整张卡总是回 `task_dispatched`，逐人结果在回执里。
//!
//! 只有名字没有 `user_uuid` 的同事：`prepare` 时宿主到同事目录里匹配，在卡面补上 `matches`
//! （见 `share_view::with_directory`），本人选定后在 `edits.colleagues` 里补齐；补完还缺就回
//! 「收件人未解析」，不执行。

use std::future::Future;

use serde_json::{json, Map, Value};

use super::{integer_of, text_of, Refusal};

/// 一次最多派给几位同事（sidecar `COLLEAGUES_MAX`）。
pub(crate) const COLLEAGUES_MAX: usize = 10;
/// 建任务或派出失败、命令没给错误码时的码（与图形版一致）。
pub(crate) const DISPATCH_FAILED_CODE: &str = "ISSUE_DISPATCH_FAILED";
const RESULT_DISPATCHED: &str = "dispatched";
const RESULT_FAILED: &str = "failed";

const SPEC_FIELD: &str = "task_dispatch";
pub(super) const FIELD_COLLEAGUES: &str = "colleagues";
pub(super) const FIELD_USER_UUID: &str = "user_uuid";
pub(super) const FIELD_NAME: &str = "name";
const FIELD_TITLE: &str = "title";
const FIELD_DESCRIPTION: &str = "description";
const FIELD_ACCEPTANCE: &str = "acceptance";
const FIELD_DUE_AT: &str = "due_at";
const FIELD_PRIORITY: &str = "priority";
const FIELD_THREAD_ID: &str = "thread_id";

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Colleague {
    pub name: String,
    pub user_uuid: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct DispatchSpec {
    pub colleagues: Vec<Colleague>,
    pub title: String,
    pub description: String,
    pub acceptance: String,
    pub due_at: Option<i64>,
    pub priority: Option<i64>,
    /// 发起的对话（只显示，不参与执行）。
    pub thread_id: String,
}

fn colleagues_of(value: Option<&Value>) -> Vec<Colleague> {
    let Some(items) = value.and_then(Value::as_array) else {
        return Vec::new();
    };
    items
        .iter()
        .filter(|item| item.is_object())
        .map(|item| Colleague {
            name: text_of(item, FIELD_NAME).trim().to_owned(),
            user_uuid: text_of(item, FIELD_USER_UUID).trim().to_owned(),
        })
        .filter(|c| !c.name.is_empty() || !c.user_uuid.is_empty())
        .take(COLLEAGUES_MAX)
        .collect()
}

/// 题面；不是派发卡（没有 `task_dispatch` 对象）时为 `None`。标题与同事在 [`plan`] 里再校验。
pub(super) fn parse(question: &Value) -> Option<DispatchSpec> {
    let spec = question.get(SPEC_FIELD).filter(|v| v.is_object())?;
    Some(DispatchSpec {
        colleagues: colleagues_of(spec.get(FIELD_COLLEAGUES)),
        title: text_of(spec, FIELD_TITLE).trim().to_owned(),
        description: text_of(spec, FIELD_DESCRIPTION),
        acceptance: text_of(spec, FIELD_ACCEPTANCE),
        due_at: integer_of(spec, FIELD_DUE_AT),
        priority: integer_of(spec, FIELD_PRIORITY),
        thread_id: text_of(spec, FIELD_THREAD_ID),
    })
}

fn invalid(field: &str) -> Refusal {
    Refusal::FieldsInvalid(field.to_owned())
}

/// 可改的文字字段：给了就必须是字符串。
fn edit_text(edits: &Map<String, Value>, field: &str, slot: &mut String) -> Result<(), Refusal> {
    match edits.get(field) {
        None => Ok(()),
        Some(Value::String(text)) => {
            *slot = text.clone();
            Ok(())
        }
        Some(_) => Err(invalid(field)),
    }
}

/// 可改的整数字段：给了必须是整数或 `null`（`null` 清掉）。
fn edit_integer(
    edits: &Map<String, Value>,
    field: &str,
    slot: &mut Option<i64>,
) -> Result<(), Refusal> {
    match edits.get(field) {
        None => Ok(()),
        Some(Value::Null) => {
            *slot = None;
            Ok(())
        }
        Some(value) => {
            *slot = Some(value.as_i64().ok_or_else(|| invalid(field))?);
            Ok(())
        }
    }
}

/// 套上本人改的字段：`title` / `description` / `acceptance` / `due_at` / `priority` / `colleagues`
/// （整组替换，规整同题面）。`edits` 为 `null` 或没给时原样。
fn apply_edits(mut spec: DispatchSpec, edits: &Value) -> Result<DispatchSpec, Refusal> {
    let edits = match edits {
        Value::Null => return Ok(spec),
        Value::Object(map) => map,
        _ => return Err(invalid("edits")),
    };
    edit_text(edits, FIELD_TITLE, &mut spec.title)?;
    spec.title = spec.title.trim().to_owned();
    edit_text(edits, FIELD_DESCRIPTION, &mut spec.description)?;
    edit_text(edits, FIELD_ACCEPTANCE, &mut spec.acceptance)?;
    edit_integer(edits, FIELD_DUE_AT, &mut spec.due_at)?;
    edit_integer(edits, FIELD_PRIORITY, &mut spec.priority)?;
    if let Some(value) = edits.get(FIELD_COLLEAGUES) {
        if !value.is_array() {
            return Err(invalid(FIELD_COLLEAGUES));
        }
        spec.colleagues = colleagues_of(Some(value));
    }
    Ok(spec)
}

/// 还没有 `user_uuid` 的同事名字。
fn unresolved(spec: &DispatchSpec) -> Vec<String> {
    spec.colleagues
        .iter()
        .filter(|c| c.user_uuid.is_empty())
        .map(|c| c.name.clone())
        .collect()
}

/// 执行计划：标题不能空、至少一位同事、每位都有 `user_uuid`、优先级放得进任务库。
pub(crate) fn plan(question: &Value, edits: &Value) -> Result<DispatchSpec, Refusal> {
    let spec = parse(question).ok_or_else(|| invalid(SPEC_FIELD))?;
    let spec = apply_edits(spec, edits)?;
    if spec.title.is_empty() {
        return Err(invalid(FIELD_TITLE));
    }
    if spec.colleagues.is_empty() {
        return Err(invalid(FIELD_COLLEAGUES));
    }
    if spec.priority.is_some_and(|p| i32::try_from(p).is_err()) {
        return Err(invalid(FIELD_PRIORITY));
    }
    let missing = unresolved(&spec);
    if !missing.is_empty() {
        return Err(Refusal::RecipientsUnresolved(missing));
    }
    Ok(spec)
}

/// `prepare` 的 `card`：规整后的题面，外加还缺 `user_uuid` 的同事名。
pub(crate) fn view(question: &Value) -> Result<Value, Refusal> {
    let spec = parse(question).ok_or_else(|| invalid(SPEC_FIELD))?;
    let colleagues: Vec<Value> = spec
        .colleagues
        .iter()
        .map(|c| json!({ FIELD_NAME: c.name, FIELD_USER_UUID: c.user_uuid }))
        .collect();
    Ok(json!({
        FIELD_TITLE: spec.title,
        FIELD_DESCRIPTION: spec.description,
        FIELD_ACCEPTANCE: spec.acceptance,
        FIELD_DUE_AT: spec.due_at,
        FIELD_PRIORITY: spec.priority,
        FIELD_THREAD_ID: spec.thread_id,
        FIELD_COLLEAGUES: colleagues,
        "unresolved": unresolved(&spec),
        "colleagues_max": COLLEAGUES_MAX,
    }))
}

/// 逐人回执的一项。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Receipt {
    pub name: String,
    pub dispatched: bool,
    pub issue_id: Option<String>,
    pub code: Option<String>,
}

/// 逐人回执 → free_text（键序同图形版 `dispatchReceiptText`）。
pub(crate) fn receipt_text(receipts: &[Receipt]) -> String {
    let rows: Vec<Value> = receipts
        .iter()
        .map(|r| {
            let mut row = Map::new();
            row.insert(FIELD_NAME.into(), r.name.clone().into());
            let result = if r.dispatched {
                RESULT_DISPATCHED
            } else {
                RESULT_FAILED
            };
            row.insert("result".into(), result.into());
            if let Some(id) = r.issue_id.as_ref().filter(|id| !id.is_empty()) {
                row.insert("issue_id".into(), id.clone().into());
            }
            if let Some(code) = r.code.as_ref().filter(|code| !code.is_empty()) {
                row.insert("code".into(), code.clone().into());
            }
            Value::Object(row)
        })
        .collect();
    Value::from(rows).to_string()
}

/// 建任务与派出（真实现在 `task_dispatch_exec`，单测换成假的）。失败回错误码（可能为空）。
pub(crate) trait DispatchOps: Sync {
    /// 按「自己」建任务，回任务 id。
    fn create(&self, spec: &DispatchSpec) -> impl Future<Output = Result<String, String>> + Send;
    /// 把任务改派给这位同事。
    fn assign(
        &self,
        issue_id: &str,
        colleague: &Colleague,
        due_at: Option<i64>,
    ) -> impl Future<Output = Result<(), String>> + Send;
}

fn code_or_default(code: String) -> Option<String> {
    Some(if code.is_empty() {
        DISPATCH_FAILED_CODE.to_owned()
    } else {
        code
    })
}

/// 逐人建任务并派出。
pub(crate) async fn run<O: DispatchOps>(ops: &O, spec: &DispatchSpec) -> Vec<Receipt> {
    let mut receipts = Vec::with_capacity(spec.colleagues.len());
    for colleague in &spec.colleagues {
        let name = if colleague.name.is_empty() {
            colleague.user_uuid.clone()
        } else {
            colleague.name.clone()
        };
        let receipt = match ops.create(spec).await {
            Err(code) => Receipt {
                name,
                dispatched: false,
                issue_id: None,
                code: code_or_default(code),
            },
            Ok(issue_id) => match ops.assign(&issue_id, colleague, spec.due_at).await {
                Ok(()) => Receipt {
                    name,
                    dispatched: true,
                    issue_id: Some(issue_id),
                    code: None,
                },
                Err(code) => Receipt {
                    name,
                    dispatched: false,
                    issue_id: Some(issue_id),
                    code: code_or_default(code),
                },
            },
        };
        receipts.push(receipt);
    }
    receipts
}

#[cfg(test)]
#[path = "task_dispatch_tests.rs"]
mod tests;
