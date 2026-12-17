//! 宿主上下文已注册、`AppState` 还没 manage 时，task 存储的 sync 读路径回错而不 panic
//! （`task_list` / `task_run_list` / `task_run_get` / `task_script_get` 在主线程跑，panic 即进程 abort）。

use std::sync::Arc;

use super::codes::TASK_STORAGE_OP_FAILED;
use super::core::{list_items, read_script, ready_state};
use super::core_runs::{list_runs, read_run};
use crate::commands::error::SerializableError;
use crate::host::context::HostContext;
use crate::host::test_support::{LoopbackEvents, NoPaths, NotReady};

const TASK_ID: &str = "task-abc";
const RUN_ID: &str = "run-1";
const SCRIPT_FILE: &str = "node-1.py";
const RUN_LIMIT: usize = 5;

fn not_ready_ctx() -> HostContext {
    HostContext::new(
        Arc::new(LoopbackEvents::default()),
        Arc::new(NoPaths),
        Arc::new(NotReady),
    )
}

fn assert_not_ready(error: Option<SerializableError>, what: &str) {
    let error = error.unwrap_or_else(|| panic!("{what} should fail before AppState is managed"));
    assert_eq!(error.code, TASK_STORAGE_OP_FAILED, "{what}");
}

#[test]
fn ready_state_returns_error_before_manage() {
    let ctx = not_ready_ctx();
    assert_not_ready(ready_state(&ctx).err(), "ready_state");
}

#[test]
fn sync_reads_return_error_before_manage() {
    let ctx = not_ready_ctx();
    assert_not_ready(list_items(&ctx).err(), "task_list");
    assert_not_ready(list_runs(&ctx, TASK_ID, RUN_LIMIT).err(), "task_run_list");
    assert_not_ready(read_run(&ctx, TASK_ID, RUN_ID).err(), "task_run_get");
    assert_not_ready(
        read_script(&ctx, TASK_ID, SCRIPT_FILE).err(),
        "task_script_get",
    );
}
