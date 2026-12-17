//! 任务图 script 节点的执行本体（设计 `docs/task/自动化任务中心设计.md` §8），图形版命令
//! `task_node_exec_script`（[`super::task_exec`]）与宿主任务引擎的 script 节点共用；两种构建都编。
//!
//! 1. 调用方给定 script 节点配置（图形版命令按 `definition.json` + 节点 id 找，任务引擎
//!    用运行中的那份）；
//! 2. 解释器绝对路径经 [`crate::runtime_bin`]（内置 Python / Node，
//!    与 agent shell / CLI 管道同一来源——探测 / 安装 / 执行同环境）；
//! 3. CWD 锁定节点声明的 `scopeDir`；快速任务未声明时兜底到该任务自身
//!    目录（`{user_root}/tasks/{task_id}`，天然存在且不越界）；
//! 4. env：继承宿主环境 + PATH 与 npm 全局 prefix 注入（`runtime_path::agent_shell_env`，
//!    与终端同源）+ 仅节点声明的白名单键（SEC3）；
//! 5. 执行统一走 [`crate::security::exec::run_oneshot`]（SEC1 单一网关，
//!    不新开旁路 spawn）；超时 clamp / 32KB 截断与 agent shell 同源；
//!    超时或取消（丢弃 future）时整棵进程树一并结束，也与 agent shell 同源；
//! 6. stdout / stderr 经 redaction 后才返回（调用方据此落 run 记录，SEC6）。
//!    超时也返回 Ok：带回收前已产生的部分输出与 `outcome`（reason=timeout），由调用方记成节点超时。

use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::task_storage;
use crate::commands::task_storage::types::{ScriptNodeConfig, ScriptRuntime};
use crate::security::exec::{
    clamp_shell_timeout, run_oneshot, OneshotError, OneshotOutput, SHELL_OUTPUT_MAX_BYTES,
};
use crate::security::redaction::redact_and_truncate;
use crate::state::AppState;
use crate::terminal::outcome::ShellOutcome;
use serde::{Deserialize, Serialize};

/// script 节点执行失败的统一错误码（与 `src/platform/errorCodes.ts` 对齐）。
pub const TASK_EXEC_FAILED: &str = "TASK_EXEC_FAILED";
const ENV_PYTHONIOENCODING: (&str, &str) = ("PYTHONIOENCODING", "utf-8");
const ENV_PYTHONUTF8: (&str, &str) = ("PYTHONUTF8", "1");

pub fn task_exec_err(op_step: &str, e: impl std::fmt::Display) -> SerializableError {
    SerializableError::new(TASK_EXEC_FAILED, format!("{}: {}", op_step, e))
}

/// 节点级执行结果（wire shape；由调用方写入 `TaskNodeRun`）。
#[derive(Serialize, Deserialize, Clone, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TaskNodeExecResult {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
    pub truncated: bool,
    pub duration_ms: u32,
    /// 怎么结束的（与 agent shell 的 `[shell_end]` 同一结构）：正常退出为 `exited` + 进程码；超时为
    /// `timeout`，`code` 为空、`wait_secs` 为上限，此时 `exit_code` 只是占位的 -1。
    pub outcome: ShellOutcome,
}

/// 进程结果 → 节点结果。超时不再丢掉已产生的输出；起不来 / 等不到仍是错误。
fn exec_result(
    result: Result<OneshotOutput, OneshotError>,
    duration_ms: u32,
) -> CommandResult<TaskNodeExecResult> {
    let (out, outcome) = match result {
        Ok(out) => {
            let outcome = ShellOutcome::exited(out.exit_code);
            (out, outcome)
        }
        Err(OneshotError::Timeout(t)) => (t.partial, ShellOutcome::timeout(t.secs)),
        Err(OneshotError::Spawn(e)) => return Err(task_exec_err("task_node_exec_script.spawn", e)),
        Err(OneshotError::Wait(e)) => return Err(task_exec_err("task_node_exec_script.wait", e)),
    };
    Ok(TaskNodeExecResult {
        exit_code: out.exit_code,
        // redaction 后才交给调用方落 run 记录（SEC6）；截断已由 run_oneshot
        // 按字节完成，这里的字符上限仅兜底 redaction 展开。
        stdout: redact_and_truncate(&out.stdout, SHELL_OUTPUT_MAX_BYTES),
        stderr: redact_and_truncate(&out.stderr, SHELL_OUTPUT_MAX_BYTES),
        truncated: out.truncated,
        duration_ms,
        outcome,
    })
}

/// 用给定的节点配置执行。图形版命令先按 `definition.json` 找到配置再调这里；任务引擎直接给
/// 本次运行的定义快照里的那份（容器子图里的 script 节点也能跑）。
pub async fn exec_script(
    state: &AppState,
    task_id: &str,
    run_id: &str,
    node_id: &str,
    config: &ScriptNodeConfig,
) -> CommandResult<TaskNodeExecResult> {
    let task_dir = task_storage::layout::task_dir(state, task_id)?;
    // 脚本源路径：script_file 过 segment 校验，锁死在 scripts/ 目录内。
    task_storage::layout::validate_segment("script_file", &config.script_file)?;
    let script_path = task_dir
        .join(task_storage::layout::fs_layout::SCRIPTS)
        .join(&config.script_file);
    if !script_path.exists() {
        return Err(task_exec_err(
            "task_node_exec_script.script_missing",
            format!("脚本源不存在: {}", config.script_file),
        ));
    }

    // 解释器：内置 runtime 单一来源（与 agent shell / CLI 管道一致）。
    let interpreter = match config.runtime {
        ScriptRuntime::Python => crate::runtime_bin::python_exe(&state.resource_dir),
        ScriptRuntime::Node => crate::runtime_bin::node_exe(&state.resource_dir),
    };

    // CWD：scopeDir 优先；快速任务未声明时兜底任务自身目录。
    let cwd = match config.scope_dir.as_deref().map(str::trim) {
        Some(dir) if !dir.is_empty() => {
            let p = std::path::PathBuf::from(dir);
            if !p.is_dir() {
                return Err(task_exec_err(
                    "task_node_exec_script.scope_dir",
                    format!("scopeDir 不存在或不是目录: {}", dir),
                ));
            }
            p
        }
        _ => task_dir.clone(),
    };

    let agent_env =
        crate::runtime_path::agent_shell_env_from_host(&state.resource_dir, &state.user_root());

    let mut cmd = tokio::process::Command::new(&interpreter);
    cmd.arg(&script_path)
        .args(&config.args)
        .current_dir(&cwd)
        .envs(agent_env)
        .env(ENV_PYTHONIOENCODING.0, ENV_PYTHONIOENCODING.1)
        .env(ENV_PYTHONUTF8.0, ENV_PYTHONUTF8.1);
    // 仅注入节点声明的白名单键（SEC3：不透传未声明变量）。
    for (k, v) in &config.env {
        cmd.env(k, v);
    }

    let timeout_secs = clamp_shell_timeout(config.timeout_secs.map(u64::from));
    tracing::info!(
        task_id = %task_id,
        run_id = %run_id,
        node_id = %node_id,
        timeout_secs,
        "task_node_exec_script: start"
    );

    let started = std::time::Instant::now();
    let result = run_oneshot(cmd, timeout_secs, SHELL_OUTPUT_MAX_BYTES).await;
    let duration_ms = u32::try_from(started.elapsed().as_millis()).unwrap_or(u32::MAX);
    exec_result(result, duration_ms)
}

#[cfg(test)]
#[path = "task_exec_tests.rs"]
mod tests;
