//! 代码节点的宿主执行入口（Q315 方案 A；JavaScript 见 Q-265 甲）：宿主直接拉起 worker 子进程。
//!
//! Python 用 sidecar 同一份可执行的 code-worker，不再经 sidecar 进程内执行：
//! - 源码形态：`<python> -m app.api.code_worker`，cwd 与 `PYTHONPATH` 为 `python/`；
//! - 打包形态：`agent-sidecar(.exe) --code-worker`（`python/app/main.py` 在任何重 import 前分流）。
//!
//! JavaScript 用随包 node 跑内嵌的 worker（[`super::code_run_js`]）。
//!
//! 协议与 `python/app/api/code_worker.py` 一致：stdin 一个 JSON `{nonce, code, input}`；结果是
//! stdout 上以 nonce 开头的那一行。子进程收进宿主进程树，超时或取消时整树结束；`AGENT_*`
//! 环境变量（sidecar 关机令牌、插件 broker 令牌）不传给子进程。
//!
//! 调用方：前端代码节点经宿主命令 `code_node_run`（本人来源，放行）与宿主任务引擎的代码节点，
//! 语言白名单 [`LANGUAGES_CODE_NODE`]；sidecar / Agent 经 `/secure/code/run`（Agent 来源，先过
//! [`crate::issues::exec_cap`]），白名单 [`LANGUAGES_GATEWAY`]，仍只认 Python。语言由调用方给白名单。

use crate::process::host_job::KIND_SHELL;
use crate::process::process_tree::{ProcessTree, TerminateOnDrop};
use serde_json::Value;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use tokio::io::AsyncWriteExt;

/// 支持的语言（与 sidecar `CodeRunRequest.language`、前端代码节点 `language` 同值）。
pub const LANGUAGE_PYTHON: &str = "python";
pub const LANGUAGE_JAVASCRIPT: &str = "javascript";
/// `/secure/code/run` 的白名单：网关只认 Python。
pub const LANGUAGES_GATEWAY: &[&str] = &[LANGUAGE_PYTHON];
/// 代码节点（图形版命令与宿主任务引擎）的白名单。
pub const LANGUAGES_CODE_NODE: &[&str] = &[LANGUAGE_PYTHON, LANGUAGE_JAVASCRIPT];
/// 片段执行超时（秒），与 sidecar `SNIPPET_TIMEOUT_SECONDS` 同值。
pub const SNIPPET_TIMEOUT_SECS: u64 = 30;
/// 打包形态的子命令，与 `code_worker.CODE_WORKER_FLAG` 同值。
pub const CODE_WORKER_FLAG: &str = "--code-worker";
/// 源码形态的模块名。
const CODE_WORKER_MODULE: &str = "app.api.code_worker";
/// 不传给子进程的环境变量前缀（与 sidecar `_SCRUBBED_ENV_PREFIXES` 同值）。
const SCRUBBED_ENV_PREFIX: &str = "AGENT_";
const ENV_PYTHONPATH: &str = "PYTHONPATH";
const STDERR_TAIL_CHARS: usize = 2000;

/// 失败码（登记在 `docs/error-codes.md`）。
pub const CODE_RUN_INVALID: &str = "CODE_RUN_INVALID";
pub const CODE_RUN_TIMEOUT: &str = "CODE_RUN_TIMEOUT";
pub const CODE_RUN_FAILED: &str = "CODE_RUN_FAILED";
/// 片段自己抛了异常：`message` 是 traceback（JavaScript 为 stack）。
pub const CODE_RUN_SNIPPET_ERROR: &str = "CODE_RUN_SNIPPET_ERROR";
/// 语言对应的运行时（随包 node）找不到。
pub const CODE_RUN_RUNTIME_MISSING: &str = "CODE_RUN_RUNTIME_MISSING";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CodeRunError {
    pub code: &'static str,
    pub message: String,
}

pub(super) fn fail(code: &'static str, message: impl Into<String>) -> CodeRunError {
    CodeRunError {
        code,
        message: message.into(),
    }
}

/// 校验请求：语言在调用方给的白名单里、代码不能为空。
pub fn validate(language: &str, code: &str, allowed: &[&str]) -> Result<(), CodeRunError> {
    if !allowed.contains(&language) {
        return Err(fail(CODE_RUN_INVALID, format!("不支持的语言: {language}")));
    }
    if code.trim().is_empty() {
        return Err(fail(CODE_RUN_INVALID, "代码为空"));
    }
    Ok(())
}

/// 子进程命令：程序、参数、cwd、追加的环境变量与要去掉的环境变量（`AGENT_*` 总是去掉）。
pub(super) struct WorkerCommand {
    pub(super) program: PathBuf,
    pub(super) args: Vec<String>,
    pub(super) cwd: Option<PathBuf>,
    pub(super) envs: Vec<(&'static str, OsString)>,
    pub(super) env_removed: Vec<&'static str>,
}

fn python_worker_command() -> Result<WorkerCommand, CodeRunError> {
    let sidecar = crate::sidecar::binary::find_sidecar_path()
        .map_err(|e| fail(CODE_RUN_FAILED, format!("{}: {}", e.code, e.message)))?;
    if sidecar.extension().is_some_and(|ext| ext == "py") {
        let python = crate::sidecar::binary::find_python_exe()
            .map_err(|e| fail(CODE_RUN_FAILED, format!("{}: {}", e.code, e.message)))?;
        let python_root = sidecar
            .parent()
            .and_then(|app| app.parent())
            .map(PathBuf::from);
        let envs = python_root
            .iter()
            .map(|root| (ENV_PYTHONPATH, python_path(root)))
            .collect();
        return Ok(WorkerCommand {
            program: PathBuf::from(python),
            args: vec!["-m".to_owned(), CODE_WORKER_MODULE.to_owned()],
            cwd: python_root,
            envs,
            env_removed: Vec::new(),
        });
    }
    Ok(WorkerCommand {
        program: sidecar,
        args: vec![CODE_WORKER_FLAG.to_owned()],
        cwd: None,
        envs: Vec::new(),
        env_removed: Vec::new(),
    })
}

/// `python/` 放在已有 `PYTHONPATH` 前面。
fn python_path(root: &Path) -> OsString {
    match std::env::var_os(ENV_PYTHONPATH) {
        Some(old) if !old.is_empty() => {
            let mut parts = vec![root.to_path_buf()];
            parts.extend(std::env::split_paths(&old));
            std::env::join_paths(parts).unwrap_or_else(|_| root.as_os_str().to_owned())
        }
        _ => root.as_os_str().to_owned(),
    }
}

fn build(worker: &WorkerCommand) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new(&worker.program);
    cmd.args(&worker.args);
    for (key, _) in std::env::vars_os() {
        let upper = key.to_string_lossy().to_uppercase();
        if upper.starts_with(SCRUBBED_ENV_PREFIX) || worker.env_removed.contains(&upper.as_str()) {
            cmd.env_remove(&key);
        }
    }
    if let Some(dir) = &worker.cwd {
        cmd.current_dir(dir);
    }
    for (key, value) in &worker.envs {
        cmd.env(key, value);
    }
    cmd.stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    crate::process::no_window::apply_tokio(&mut cmd);
    crate::process::process_tree::prepare_tokio(&mut cmd);
    cmd
}

/// 执行片段，返回节点输出：有 `output`（Python 的 `output` 变量、JavaScript 的返回值）用它，
/// 否则 stdout 能解析成 JSON 就用 JSON，再否则用文本。`allowed` 是调用方的语言白名单。
/// 取消即丢弃返回的 future：进程树随 `TerminateOnDrop` 结束。
pub async fn run(
    language: &str,
    code: &str,
    input: Value,
    allowed: &[&str],
) -> Result<Value, CodeRunError> {
    validate(language, code, allowed)?;
    let worker = if language == LANGUAGE_JAVASCRIPT {
        super::code_run_js::worker_command()?
    } else {
        python_worker_command()?
    };
    let nonce = uuid::Uuid::new_v4().simple().to_string();
    let payload = serde_json::json!({ "nonce": nonce, "code": code, "input": input });
    let mut child = build(&worker)
        .spawn()
        .map_err(|e| fail(CODE_RUN_FAILED, format!("启动代码执行进程失败：{e}")))?;
    crate::process::host_job::adopt_tokio(&child, KIND_SHELL);
    let mut tree = TerminateOnDrop::new(ProcessTree::adopt_tokio(&child, KIND_SHELL));
    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(payload.to_string().as_bytes())
            .await
            .map_err(|e| fail(CODE_RUN_FAILED, format!("写入代码执行进程失败：{e}")))?;
    }
    let timeout = std::time::Duration::from_secs(SNIPPET_TIMEOUT_SECS);
    let output = match tokio::time::timeout(timeout, child.wait_with_output()).await {
        Ok(Ok(output)) => output,
        Ok(Err(e)) => return Err(fail(CODE_RUN_FAILED, format!("等待代码执行进程失败：{e}"))),
        // `tree` 未解除，随返回 drop 结束整棵树；`kill_on_drop` 兜底外层进程。
        Err(_) => {
            return Err(fail(
                CODE_RUN_TIMEOUT,
                format!("代码执行超时（超过 {SNIPPET_TIMEOUT_SECS} 秒）"),
            ))
        }
    };
    tree.defuse();
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    parse_result(&nonce, &stdout, &stderr, output.status.code())
}

/// 解析 worker 的结果行（纯函数，单测用）。
pub fn parse_result(
    nonce: &str,
    stdout: &str,
    stderr: &str,
    exit_code: Option<i32>,
) -> Result<Value, CodeRunError> {
    let line = stdout
        .lines()
        .rev()
        .find_map(|line| line.strip_prefix(nonce));
    let Some(line) = line else {
        let tail: String = {
            let chars: Vec<char> = stderr.chars().collect();
            let start = chars.len().saturating_sub(STDERR_TAIL_CHARS);
            chars[start..].iter().collect()
        };
        let code = exit_code.map_or_else(|| "未知".to_owned(), |c| c.to_string());
        return Err(fail(
            CODE_RUN_FAILED,
            format!("代码执行进程异常退出（退出码 {code}）\n{}", tail.trim())
                .trim()
                .to_owned(),
        ));
    };
    let result: Value = serde_json::from_str(line)
        .map_err(|e| fail(CODE_RUN_FAILED, format!("代码执行结果无法解析：{e}")))?;
    if result.get("ok").and_then(Value::as_bool) != Some(true) {
        let error = result
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or_default();
        return Err(fail(CODE_RUN_SNIPPET_ERROR, error.to_owned()));
    }
    let output = result.get("output").cloned().unwrap_or(Value::Null);
    if !output.is_null() {
        return Ok(output);
    }
    let printed = result
        .get("stdout")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim();
    if printed.is_empty() {
        return Ok(Value::Null);
    }
    Ok(serde_json::from_str(printed).unwrap_or_else(|_| Value::String(printed.to_owned())))
}

#[cfg(test)]
mod tests {
    use super::*;

    const NONCE: &str = "abc123";

    #[test]
    fn only_python_with_code_is_valid() {
        assert!(validate(LANGUAGE_PYTHON, "output = 1", LANGUAGES_GATEWAY).is_ok());
        assert_eq!(
            validate("ruby", "x", LANGUAGES_CODE_NODE).unwrap_err().code,
            CODE_RUN_INVALID
        );
        assert_eq!(
            validate(LANGUAGE_PYTHON, "  ", LANGUAGES_GATEWAY)
                .unwrap_err()
                .code,
            CODE_RUN_INVALID
        );
    }

    #[test]
    fn javascript_is_code_node_only() {
        assert!(validate(LANGUAGE_JAVASCRIPT, "return 1", LANGUAGES_CODE_NODE).is_ok());
        assert_eq!(
            validate(LANGUAGE_JAVASCRIPT, "return 1", LANGUAGES_GATEWAY)
                .unwrap_err()
                .code,
            CODE_RUN_INVALID
        );
    }

    #[test]
    fn output_variable_wins_and_noise_lines_are_ignored() {
        let stdout =
            format!("garbage\n{NONCE}{{\"ok\":true,\"output\":42,\"stdout\":\"noise\"}}\n");
        assert_eq!(parse_result(NONCE, &stdout, "", Some(0)).unwrap(), 42);
    }

    #[test]
    fn printed_json_becomes_output_else_text() {
        let json = format!("{NONCE}{{\"ok\":true,\"output\":null,\"stdout\":\"{{\\\"a\\\":1}}\"}}");
        assert_eq!(
            parse_result(NONCE, &json, "", Some(0)).unwrap(),
            serde_json::json!({ "a": 1 })
        );
        let text = format!("{NONCE}{{\"ok\":true,\"output\":null,\"stdout\":\"hi\"}}");
        assert_eq!(parse_result(NONCE, &text, "", Some(0)).unwrap(), "hi");
    }

    #[test]
    fn snippet_error_and_crash_are_reported() {
        let err = format!("{NONCE}{{\"ok\":false,\"error\":\"ValueError: bad\"}}");
        let found = parse_result(NONCE, &err, "", Some(0)).unwrap_err();
        assert_eq!(found.code, CODE_RUN_SNIPPET_ERROR);
        assert!(found.message.contains("ValueError"));
        let crash = parse_result(NONCE, "no result", "boom", Some(1)).unwrap_err();
        assert_eq!(crash.code, CODE_RUN_FAILED);
        assert!(crash.message.contains("boom"));
    }
}
