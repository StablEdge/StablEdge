//! `task` 领域命令注册（覆盖 `task_storage`, `task_exec`, `flow_http`）。
//! 新命令追加到列表里同模块的相邻位置；链路说明见 `command_registry/mod.rs`。

macro_rules! task_commands {
    ([$($acc:tt)*] $next:ident! $(, $rest:ident!)*) => {
        $next!([$($acc)*
            // task_storage（P3-任务中心 P1）：任务定义 + 运行记录，
            // 错误码 TASK_STORAGE_OP_FAILED / TASK_GRAPH_INVALID。
            crate::commands::task_storage::definitions::task_list,
            crate::commands::task_storage::definitions::task_get,
            crate::commands::task_storage::definitions::task_save,
            crate::commands::task_storage::definitions::task_delete,
            crate::commands::task_storage::runs::task_run_list,
            crate::commands::task_storage::runs::task_run_get,
            crate::commands::task_storage::runs::task_run_save,
            // task 域 P2：脚本源读写 + script 节点执行（security::exec 单一网关）
            crate::commands::task_storage::scripts::task_script_save,
            crate::commands::task_storage::scripts::task_script_get,
            crate::commands::task_exec::task_node_exec_script,
            // Q315：工作流代码节点（Python）经宿主执行（本人来源，不受外部任务执行封顶约束）。
            crate::commands::code_node::code_node_run,
            crate::commands::flow_http::flow_http_request,
            // 对话定时（0.4.5）：定时项与运行记录，错误码 SCHEDULE_* / THREAD_SCHEDULE_*。
            crate::commands::thread_schedule::thread_schedule_list,
            crate::commands::thread_schedule::thread_schedule_cancel,
            crate::commands::thread_schedule::thread_schedule_set_paused,
            crate::commands::thread_schedule::thread_schedule_pending,
            crate::commands::thread_schedule::thread_schedule_claim,
            crate::commands::thread_schedule::thread_schedule_settle,
            crate::commands::thread_schedule::thread_schedule_runs_list,
            crate::commands::thread_schedule::thread_schedule_mark_read,
            crate::commands::thread_schedule::thread_schedule_delete,
        ] $($rest!),*)
    };
}
