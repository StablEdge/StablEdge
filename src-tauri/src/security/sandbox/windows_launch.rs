//! 在 AppContainer 里起脚本进程、等结束、收输出（仅 Windows）。授权、遮挡、联网由 `windows` 备好。

use super::windows_network::prepend_notice;
use super::windows_network_share::SharedNetwork;
use super::{SandboxCommand, SandboxError, SandboxPolicy};
use crate::process::output::decode_console_bytes;
use crate::security::exec::{truncate_at_char_boundary, OneshotOutput};
use rappct::{
    launch::{launch_in_container_with_io, JobLimits, LaunchOptions, StdioConfig},
    AppContainerProfile, KnownCapability, SecurityCapabilitiesBuilder,
};
use std::io::Read;
use std::path::Path;

/// 进程令牌里的占位能力名（只为让令牌带上一个本产品专属的能力 SID）。
pub(super) const PLACEHOLDER_CAPABILITY: &str = "stabledgeSkillScriptSandbox";
const STDOUT_SUFFIX: &str = "\n... [output truncated]";
const STDERR_SUFFIX: &str = "\n... [stderr truncated]";
/// 管道每次读的块大小。
const READ_CHUNK_BYTES: usize = 8192;
/// 超出上限后多留的字节数，截断判定才知道「确实超了」。
const OVERFLOW_PROBE_BYTES: usize = 4;

/// 占位能力的 SID（字符串形式），遮挡核验把它列进禁止名单。
pub(super) fn placeholder_capability_sids() -> Result<Vec<String>, SandboxError> {
    rappct::capability::derive_named_capability_sids(&[PLACEHOLDER_CAPABILITY])
        .map(|sids| sids.into_iter().map(|sid| sid.sid_sddl).collect())
        .map_err(|_| SandboxError::Setup)
}

/// 起进程、等结束、收输出；任何一步出错都直接返回，授权与遮挡由调用方收尾。
pub(super) async fn launch_and_wait(
    profile: &AppContainerProfile,
    command: SandboxCommand,
    policy: &SandboxPolicy,
    network: &SharedNetwork,
) -> Result<OneshotOutput, SandboxError> {
    let mut capability_builder =
        SecurityCapabilitiesBuilder::new(&profile.sid).with_named(&[PLACEHOLDER_CAPABILITY]);
    if network.is_online() {
        capability_builder = capability_builder.with_known(&[KnownCapability::InternetClient]);
    }
    let capabilities = capability_builder
        .build()
        .map_err(|_| SandboxError::Setup)?;
    let mut environment = rappct::launch::merge_parent_env(command.env);
    add_required_profile_environment(&mut environment);
    environment.sort_by(|left, right| {
        left.0
            .to_string_lossy()
            .to_ascii_lowercase()
            .cmp(&right.0.to_string_lossy().to_ascii_lowercase())
    });
    let options = LaunchOptions {
        exe: command.program.clone(),
        cmdline: Some(windows_command_line(&command.program, &command.args)),
        cwd: Some(command.cwd),
        env: Some(environment),
        stdio: StdioConfig::Pipe,
        join_job: Some(JobLimits {
            memory_bytes: Some(policy.memory_bytes),
            cpu_rate_percent: Some(policy.cpu_percent),
            kill_on_job_close: true,
        }),
        // 宿主是 GUI 进程：不带它，沙箱里的 python.exe / node.exe 会弹出可见的 conhost 窗口。
        creation_flags: crate::process::no_window::windows_creation_flags(),
        ..Default::default()
    };
    let mut launched =
        launch_in_container_with_io(&capabilities, &options).map_err(|_| SandboxError::Spawn)?;
    let stdout = launched.stdout.take().ok_or(SandboxError::Spawn)?;
    let stderr = launched.stderr.take().ok_or(SandboxError::Spawn)?;
    drop(launched.stdin.take());

    let output_limit = policy.max_output_bytes;
    let stdout_task = tokio::task::spawn_blocking(move || read_limited(stdout, output_limit));
    let stderr_task = tokio::task::spawn_blocking(move || read_limited(stderr, output_limit));
    let timeout = std::time::Duration::from_secs(policy.timeout_secs);
    let wait_task = tokio::task::spawn_blocking(move || launched.wait(Some(timeout)));
    let code = wait_task
        .await
        .map_err(|_| SandboxError::Wait)?
        .map_err(|error| {
            if error.to_string().contains("timeout") {
                SandboxError::Timeout
            } else {
                SandboxError::Wait
            }
        })?;
    let stdout_bytes = stdout_task
        .await
        .map_err(|_| SandboxError::Wait)?
        .map_err(|_| SandboxError::Wait)?;
    let stderr_bytes = stderr_task
        .await
        .map_err(|_| SandboxError::Wait)?
        .map_err(|_| SandboxError::Wait)?;
    let mut stdout = decode_console_bytes(&stdout_bytes);
    let mut stderr = decode_console_bytes(&stderr_bytes);
    let truncated = truncate_at_char_boundary(&mut stdout, policy.max_output_bytes, STDOUT_SUFFIX)
        | truncate_at_char_boundary(&mut stderr, policy.max_output_bytes, STDERR_SUFFIX);
    prepend_notice(&mut stderr, network.offline_notice());
    Ok(OneshotOutput {
        stdout,
        stderr,
        exit_code: i32::try_from(code).unwrap_or(-1),
        truncated,
    })
}

fn read_limited(mut file: std::fs::File, limit: usize) -> std::io::Result<Vec<u8>> {
    let mut bytes = Vec::with_capacity(limit.min(READ_CHUNK_BYTES));
    let mut chunk = [0_u8; READ_CHUNK_BYTES];
    loop {
        let read = file.read(&mut chunk)?;
        if read == 0 {
            break;
        }
        let remaining = limit
            .saturating_add(OVERFLOW_PROBE_BYTES)
            .saturating_sub(bytes.len());
        bytes.extend_from_slice(&chunk[..read.min(remaining)]);
    }
    Ok(bytes)
}

fn add_required_profile_environment(
    environment: &mut Vec<(std::ffi::OsString, std::ffi::OsString)>,
) {
    for key in [
        "ALLUSERSPROFILE",
        "APPDATA",
        "LOCALAPPDATA",
        "ProgramData",
        "SystemDrive",
        "USERPROFILE",
    ] {
        if !environment.iter().any(|(name, _)| name == key) {
            if let Some(value) = std::env::var_os(key) {
                environment.push((key.into(), value));
            }
        }
    }
}

fn windows_command_line(program: &Path, args: &[std::ffi::OsString]) -> String {
    std::iter::once(program.as_os_str().to_owned())
        .chain(args.iter().cloned())
        .map(|value| quote_windows_arg(&value.to_string_lossy()))
        .collect::<Vec<_>>()
        .join(" ")
}

fn quote_windows_arg(value: &str) -> String {
    let mut quoted = String::from("\"");
    let mut backslashes = 0usize;
    for character in value.chars() {
        match character {
            '\\' => backslashes += 1,
            '"' => {
                quoted.push_str(&"\\".repeat(backslashes * 2 + 1));
                quoted.push('"');
                backslashes = 0;
            }
            _ => {
                quoted.push_str(&"\\".repeat(backslashes));
                backslashes = 0;
                quoted.push(character);
            }
        }
    }
    quoted.push_str(&"\\".repeat(backslashes * 2));
    quoted.push('"');
    quoted
}

#[cfg(test)]
#[path = "windows_launch_tests.rs"]
mod tests;
