//! 「这一轮改了哪些文件」。
//!
//! 来源是安全网关写前钩子记下的对话级改动（`edit_cache::list_changes`，和图形版输入框上方
//! 那条「N 个文件」同源），与 Agent 自己报告了什么无关。对话级清单是「自上次保留以来」的累计，
//! 所以轮前记一份每个文件的累计增删行，轮后比一比：新出现的、或累计行数变了的，就是这一轮改的。

use std::collections::HashMap;
use std::path::Path;

use serde_json::{json, Value};

use super::protocol::{required_str, BridgeResult};
use super::threads::validate_thread_id;
use crate::edit_cache::{self, EditChange};

/// 轮前快照：路径 → 过程累计的（增，删）行数。
pub(super) type Baseline = HashMap<String, (u32, u32)>;

pub(super) fn baseline(user_root: &Path, thread_id: &str) -> Baseline {
    baseline_of(&edit_cache::list_changes(user_root, thread_id))
}

fn baseline_of(changes: &[EditChange]) -> Baseline {
    changes
        .iter()
        .map(|c| (c.path.clone(), (c.churn_added, c.churn_removed)))
        .collect()
}

/// 相对轮前快照变过的文件。
pub(super) fn changed_since<'a>(before: &Baseline, after: &'a [EditChange]) -> Vec<&'a EditChange> {
    after
        .iter()
        .filter(|c| before.get(&c.path) != Some(&(c.churn_added, c.churn_removed)))
        .collect()
}

pub(super) fn change_json(change: &EditChange) -> Value {
    json!({
        "path": change.path,
        "kind": change.kind,
        "added": change.added,
        "removed": change.removed,
        "binary": change.binary,
    })
}

/// 轮后：这一轮改过的文件（终端 `turn_end` 推送用）。
pub(super) fn turn_changes(user_root: &Path, thread_id: &str, before: &Baseline) -> Vec<Value> {
    let after = edit_cache::list_changes(user_root, thread_id);
    changed_since(before, &after)
        .into_iter()
        .map(change_json)
        .collect()
}

/// 这条对话自上次「保留」以来改过的全部文件。
pub(super) async fn changes(params: &Value) -> BridgeResult {
    let thread_id = validate_thread_id(required_str(params, "thread_id")?)?;
    let state = crate::host::app_state();
    let items: Vec<Value> = crate::edit_cache::list_changes(&state.user_root(), thread_id)
        .iter()
        .map(change_json)
        .collect();
    Ok(Value::from(items))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::edit_cache::EditChangeKind;

    fn change(path: &str, churn_added: u32) -> EditChange {
        EditChange {
            path: path.into(),
            kind: EditChangeKind::Modified,
            added: churn_added,
            removed: 0,
            churn_added,
            churn_removed: 0,
            binary: false,
        }
    }

    #[test]
    fn only_new_or_grown_files_count_as_this_turn() {
        let before = baseline_of(&[change("a.rs", 3), change("b.rs", 1)]);
        let after = vec![change("a.rs", 3), change("b.rs", 4), change("c.rs", 2)];
        let paths: Vec<&str> = changed_since(&before, &after)
            .into_iter()
            .map(|c| c.path.as_str())
            .collect();
        assert_eq!(paths, ["b.rs", "c.rs"]);
    }

    #[test]
    fn change_json_reports_line_counts() {
        let value = change_json(&change("a.rs", 5));
        assert_eq!(value["path"], "a.rs");
        assert_eq!(value["kind"], "modified");
        assert_eq!(value["added"], 5);
    }
}
