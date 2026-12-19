//! 拼 sidecar 子进程的启动命令（可执行、参数、环境变量）。从 `manager` 拆出，spawn 和握手留在那边。
//!
//! 0.4.7 管道化后 sidecar 不再监听端口：没有 `--port` / `--dev`，也不再注入入站令牌和关机令牌，
//! stdin、stdout 归私有管道（见 `super::pipe`），日志只走 stderr 和文件。安全网关回调仍走 TCP
//! （`--security-port`、`AGENT_RUST_SECURITY_URL`），后续再挪进管道。

use std::ffi::OsString;

use tokio::process::Command;

use super::binary::{find_python_exe, find_sidecar_path};
use super::error::SidecarStartError;

/// importtime 深挖工具开关（与 Python 侧 `app/startup_timing.py::IMPORTTIME_ENV`
/// 的**值必须一致**，跨进程契约单一来源；见 `docs/工程化强制性要求.md` §5.2）。
/// 置为 `"1"` 时，py 脚本模式给解释器追加 `-X importtime`，并把该变量透传给
/// sidecar 子进程；onefile 生产二进制无可控解释器，不适用（见稳定性方案 ③）。
const IMPORTTIME_ENV: &str = "STABLEDGE_IMPORTTIME";
const IMPORTTIME_ON: &str = "1";
const CAPTURE_LLM_ENV: &str = "STABLEDGE_CAPTURE_LLM_PAYLOAD";
const CAPTURE_LLM_DIR_ENV: &str = "STABLEDGE_CAPTURE_LLM_PAYLOAD_DIR";
const E2E_FAKE_LLM_ENV: &str = "STABLEDGE_E2E_FAKE_LLM";
const SECURITY_URL_ENV: &str = "AGENT_RUST_SECURITY_URL";
const PLUGIN_BROKER_TOKEN_ENV: &str = "AGENT_PLUGIN_BROKER_TOKEN";
const LOG_DIR_ENV: &str = "STABLEDGE_LOG_DIR";
/// 产品形态（与 Python `app/flavor.py` 读的变量一致）。
const FLAVOR_ENV: &str = "STABLEDGE_FLAVOR";
/// 与 Python 侧 `app/host_watch.py::HOST_PID_ENV` 一致（mac 分支）。
const HOST_PID_ENV: &str = "STABLEDGE_HOST_PID";
const SECURITY_PORT_ARG: &str = "--security-port";
const PY_MODULE_ARGS: [&str; 2] = ["-m", "app.main"];
const IMPORTTIME_ARGS: [&str; 2] = ["-X", "importtime"];

/// 一次 spawn 的输入。
pub(crate) struct Launch<'a> {
    pub security_port: u16,
    pub plugin_broker_token: &'a str,
    /// 调用方额外给的环境变量（如 Me 的 `STABLEDGE_ME_CORE_DIR`）。
    pub extra_env: &'a [(String, OsString)],
}

/// 找到 sidecar 并拼好命令（尚未设 stdio）。
pub(super) fn build(launch: &Launch<'_>) -> Result<Command, SidecarStartError> {
    let sidecar_path = find_sidecar_path()?;
    tracing::info!("Starting Python sidecar: {:?}", sidecar_path);
    let is_py_script = sidecar_path.extension().is_some_and(|ext| ext == "py");

    let mut cmd = if is_py_script {
        let python_exe = find_python_exe()?;
        let mut c = Command::new(&python_exe);
        crate::process::no_window::apply_tokio(&mut c);
        if let Some(python_root) = sidecar_path.parent().and_then(|app| app.parent()) {
            tracing::info!("Setting sidecar cwd to {:?}", python_root);
            c.current_dir(python_root);
        }
        // importtime 深挖（仅 py 脚本模式）：置于 `-m app.main` 之前。
        if std::env::var(IMPORTTIME_ENV).is_ok_and(|v| v == IMPORTTIME_ON) {
            tracing::info!(
                "{IMPORTTIME_ENV}={IMPORTTIME_ON}: launching sidecar with -X importtime"
            );
            c.args(IMPORTTIME_ARGS);
        }
        c.args(PY_MODULE_ARGS);
        c
    } else {
        let mut c = Command::new(&sidecar_path);
        crate::process::no_window::apply_tokio(&mut c);
        c
    };

    let security_port = launch.security_port;
    cmd.args([SECURITY_PORT_ARG, &security_port.to_string()]);
    cmd.env(
        SECURITY_URL_ENV,
        format!("http://127.0.0.1:{security_port}"),
    );
    cmd.env(PLUGIN_BROKER_TOKEN_ENV, launch.plugin_broker_token);
    crate::sac::apply_to_command(&mut cmd); // SAC 开着时提示词不再引导现装扩展模块
    cmd.env(LOG_DIR_ENV, crate::observability::logs_dir());
    cmd.env(FLAVOR_ENV, crate::flavor::FLAVOR_NAME);
    // 宿主崩溃 / 强退 / 跳过析构退出时 `Drop` 不会执行，sidecar 据此自行退出
    // （onefile 下强杀只杀到 bootloader）。
    cmd.env(HOST_PID_ENV, std::process::id().to_string());
    // 排查 prompt cache 前缀漂移用的取证开关：把发往模型的完整 JSON 请求落盘。
    //
    // 必须显式开启，不能跟着 `debug_assertions` 走。每次请求都写一份完整上下文
    // （实测单份 100–280KB，一轮对话几十份），既是无上限的磁盘写入，也是把用户
    // 对话原文摊在磁盘上——不该是所有 dev 构建的默认行为。开启方式：给 host
    // 进程设 `STABLEDGE_CAPTURE_LLM_PAYLOAD=1`，与下面 E2E 变量同一套透传姿态。
    if let Ok(v) = std::env::var(CAPTURE_LLM_ENV) {
        let capture_dir = crate::observability::llm_captures_dir();
        cmd.env(CAPTURE_LLM_ENV, v);
        cmd.env(CAPTURE_LLM_DIR_ENV, &capture_dir);
        tracing::warn!("Full LLM payload capture enabled: {:?}", capture_dir);
    }
    // **P10-5b**：仅当 host 进程已被注入 `STABLEDGE_E2E_FAKE_LLM` 时才透传给 sidecar 子进程；
    // 普通用户启动二进制时该变量不存在，sidecar 走真生产路径，行为字节级不变。
    if let Ok(v) = std::env::var(E2E_FAKE_LLM_ENV) {
        cmd.env(E2E_FAKE_LLM_ENV, v);
    }
    // 透传 importtime 开关，sidecar 侧可据此决定是否落 importtime 报告。
    if let Ok(v) = std::env::var(IMPORTTIME_ENV) {
        cmd.env(IMPORTTIME_ENV, v);
    }
    for (key, value) in launch.extra_env {
        cmd.env(key, value);
    }
    Ok(cmd)
}
